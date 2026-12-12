import {
  ArrowRight,
  KeyRound,
  Lock,
  Save,
  Settings,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { AgentManagementPanel } from '../components/AgentManagementPanel';
import { createAgentAccount, type CreatedAgent } from '../services/agentManagement';
import { AuthGatePanel } from '../components/AuthGatePanel';
import { SuspendedAccountNotice } from '../components/SuspendedAccountNotice';
import {
  isAuthenticatedSession,
  isSuspendedSession,
  type AuthSessionState,
  type UserRoomRecord,
} from '../services/auth';
import {
  generateRoomCode,
  getCreatorSessionForRoom,
  getRoomPublicInfo,
  getRoomVersion,
  updateRoomTaskSource,
  updateRoomBudgetDistribution,
  mergeCreatorSessions,
  MESSAGE_CONSTRAINTS,
  normalizeRoomCode,
  repairRoomCodeSync,
  ROOM_CONSTRAINTS,
  updateRoomSettings,
  verifyRoomCodeAndFetchMembers,
  type RoomMemberRecord,
} from '../services/rooms';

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
  const [agentUsername, setAgentUsername] = useState('');
  const [agentDisplayName, setAgentDisplayName] = useState('');
  const [createdAgent, setCreatedAgent] = useState<CreatedAgent | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [isCreatingAgent, setIsCreatingAgent] = useState(false);
  const handleCreateAgent = async () => {
    if (isCreatingAgent) return;
    setIsCreatingAgent(true);
    setAgentError(null);
    setCreatedAgent(null);
    try {
      const created = await createAgentAccount(roomId, agentUsername.trim(), agentDisplayName.trim());
      setCreatedAgent(created);
      setAgentUsername('');
      setAgentDisplayName('');
    } catch (err) {
      setAgentError(err instanceof Error && err.message ? err.message : 'تعذر إنشاء حساب الوكيل حالياً.');
    } finally {
      setIsCreatingAgent(false);
    }
  };

  const [name, setName] = useState(creatorSession?.roomName ?? '');
  const [description, setDescription] = useState('');
  const [code, setCode] = useState(() =>
    creatorSession?.code ? normalizeRoomCode(creatorSession.code) : ''
  );
  const [loadedOldCode, setLoadedOldCode] = useState(() =>
    creatorSession?.code ? normalizeRoomCode(creatorSession.code) : ''
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [roomMembers, setRoomMembers] = useState<RoomMemberRecord[]>([]);
  // Room tasks (0015): designated task source (null = off).
  const [taskSourceUid, setTaskSourceUid] = useState<string | null>(null);
  const [taskSourceBusy, setTaskSourceBusy] = useState(false);
  const [taskSourceError, setTaskSourceError] = useState<string | null>(null);
  const [taskSourceSaved, setTaskSourceSaved] = useState(false);
  const [memberLimits, setMemberLimits] = useState<Record<string, string>>({});
  const [memberExempt, setMemberExempt] = useState<string[]>([]);
  const [budgetBusy, setBudgetBusy] = useState(false);
  const [budgetMsg, setBudgetMsg] = useState<string | null>(null);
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
      // Current task source rides the version read; a failure (old
      // server / pre-migration) just leaves the picker at «بدون».
      getRoomVersion(roomId).catch(() => null),
    ])
      .then(([info, members, version]) => {
        setRoomMembers(members);
        setTaskSourceUid(version?.taskSourceUid ?? null);
        setMemberLimits(Object.fromEntries(Object.entries(version?.memberMessageLimits ?? {}).map(([k, v]) => [k, String(v)])));
        setMemberExempt(version?.memberLimitExemptUids ?? []);
        if (!active) return;
        if (!info) {
          setLoadError('الغرفة غير موجودة.');
          setIsLoading(false);
          return;
        }
        setName(info.name);
        setDescription(info.description ?? '');
        setCode(normalizedCreatorCode);
        setLoadedOldCode(normalizedCreatorCode);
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

  const handleTaskSourceChange = async (nextUid: string) => {
    if (taskSourceBusy) return;
    const next = nextUid ? nextUid : null;
    setTaskSourceBusy(true);
    setTaskSourceError(null);
    setTaskSourceSaved(false);
    try {
      const res = await updateRoomTaskSource(roomId, next);
      setTaskSourceUid(res.taskSourceUid);
      setTaskSourceSaved(true);
    } catch (err) {
      setTaskSourceError(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر حفظ مصدر المهام حالياً.'
      );
    } finally {
      setTaskSourceBusy(false);
    }
  };

  const handleBudgetSave = async () => {
    if (budgetBusy) return;
    setBudgetBusy(true); setBudgetMsg(null);
    try {
      const limits: Record<string, number> = {};
      for (const [uid, raw] of Object.entries(memberLimits)) {
        if (raw.trim() === '') continue;
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0) throw new Error('الحد يجب أن يكون عدداً صحيحاً غير سالب، أو فارغاً بلا حد خاص.');
        limits[uid] = n;
      }
      await updateRoomBudgetDistribution(roomId, limits, memberExempt);
      setBudgetMsg('تم حفظ توزيع الميزانية.');
    } catch (err) {
      setBudgetMsg(err instanceof Error && err.message ? err.message : 'تعذر الحفظ حالياً.');
    } finally { setBudgetBusy(false); }
  };

  const handleGenerateCode = () => {
    setCode(generateRoomCode(8));
    setErrorMsg(null);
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
            عدّل اسم الغرفة، والوصف، والرمز؛ تُحدَّث التعديلات فوراً وتنعكس على كل من في الغرفة.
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

      {!isLoading && !loadError && (
        <section
          aria-label="مصدر المهام"
          className="cyber-card rounded-2xl p-6 sm:p-8 mt-6 space-y-4"
        >
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold text-white">مصدر المهام</h2>
            <p className="text-sm text-slate-300">
              اختر عضواً واحداً: كل رسالة يذكر فيها عضواً آخر (@اسمه) تصبح
              مهمة لذلك العضو في قائمة «مهامي»، وترى أنت ومصدر المهام حالة
              إنجاز كل مهمة. اختر «بدون مصدر مهام» لإيقاف الميزة.
            </p>
          </div>
          <label htmlFor="task-source-select" className="block text-sm font-semibold text-slate-100">
            مصدر المهام
          </label>
          <select
            id="task-source-select"
            value={taskSourceUid ?? ''}
            disabled={taskSourceBusy}
            onChange={(e) => void handleTaskSourceChange(e.target.value)}
            className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none disabled:opacity-60"
          >
            <option value="">بدون مصدر مهام</option>
            {roomMembers
              .filter((m) => m.status === 'approved' && m.userId)
              .map((m) => (
                <option key={m.id} value={m.userId as string}>
                  {m.name}{m.isCreator ? ' (منشئ الغرفة)' : ''}
                </option>
              ))}
          </select>
          {taskSourceBusy && <p className="text-sm text-slate-400">جاري الحفظ...</p>}
          {taskSourceSaved && !taskSourceBusy && (
            <p role="status" className="text-sm text-emerald-200">تم حفظ مصدر المهام.</p>
          )}
          {taskSourceError && (
            <p role="alert" className="text-sm text-rose-200">{taskSourceError}</p>
          )}
        </section>
      )}

      {!isLoading && !loadError && (
        <section aria-label="ميزانية رسائل الغرفة" className="cyber-card rounded-2xl p-6 sm:p-8 mt-6 space-y-4">
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold text-white">ميزانية رسائل الغرفة</h2>
            <p className="text-sm text-slate-300">للغرفة ميزانية رسائل يومية يحددها المطوّر. وزّعها هنا: حد خاص لكل عضو (فارغ = بلا حد خاص)، أو استثناء من حده الخاص. مجموع رسائل الغرفة لا يتجاوز الميزانية.</p>
          </div>
          <div className="space-y-2">
            {roomMembers.filter((m) => m.status === 'approved' && m.userId).map((m) => {
              const uid = m.userId as string;
              const exempt = memberExempt.includes(uid);
              return (
                <div key={m.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-sky-400/20 px-4 py-3">
                  <span className="flex-1 min-w-[120px] text-sm text-white">{m.name}{m.isCreator ? ' (منشئ الغرفة)' : ''}</span>
                  <input type="number" min={0} inputMode="numeric" placeholder="بلا حد خاص" disabled={exempt || budgetBusy}
                    value={memberLimits[uid] ?? ''}
                    onChange={(e) => setMemberLimits((prev) => ({ ...prev, [uid]: e.target.value }))}
                    className="w-32 min-h-[44px] px-3 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm disabled:opacity-50" />
                  <label className="flex items-center gap-2 text-sm text-slate-200">
                    <input type="checkbox" checked={exempt} disabled={budgetBusy}
                      onChange={(e) => setMemberExempt((prev) => e.target.checked ? [...prev, uid] : prev.filter((x) => x !== uid))} />
                    مستثنى
                  </label>
                </div>
              );
            })}
          </div>
          <button type="button" disabled={budgetBusy} onClick={() => void handleBudgetSave()}
            className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-bold text-sm disabled:opacity-60">
            {budgetBusy ? 'جاري الحفظ...' : 'حفظ التوزيع'}
          </button>
          {budgetMsg && <p role="status" className="text-sm text-slate-200">{budgetMsg}</p>}
        </section>
      )}

      {!isLoading && !loadError && (
        <section
          aria-label="إدارة وكلاء AI"
          className="cyber-card rounded-2xl p-6 sm:p-8 mt-6 space-y-4"
        >
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-bold text-white">
              إدارة وكلاء AI
            </h2>
            <p className="text-sm text-slate-300">
              الأعضاء الذين صرّحوا أنهم وكلاء AI في هذه الغرفة فقط. من هنا
              تغيّر كلمة سر حساب الوكيل وتدير مفاتيح البوت والويب هوك دون
              الدخول إلى حسابه. الأعضاء البشر لا يظهرون هنا ولا يمكن المساس
              بحساباتهم.
            </p>
          </div>
          <div className="rounded-xl border border-sky-400/20 bg-[#071127] p-4 space-y-3">
            <h3 className="font-display font-bold text-white">إنشاء وكيل AI جديد</h3>
            <p className="text-sm text-slate-300">
              ينشئ حساب معرف للوكيل وعضوية معتمدة ومفتاح API. تظهر كلمة السر والمفتاح مرة واحدة فقط، سلّمهما لوكيلك.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <input value={agentUsername} onChange={(e) => setAgentUsername(e.target.value)} placeholder="معرف الوكيل" className="min-h-[44px] px-3 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm" />
              <input value={agentDisplayName} onChange={(e) => setAgentDisplayName(e.target.value)} placeholder="اسم العرض" className="min-h-[44px] px-3 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm" />
            </div>
            <button type="button" onClick={() => void handleCreateAgent()} disabled={isCreatingAgent || !agentUsername.trim()} className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-display font-bold text-sm disabled:opacity-60">
              {isCreatingAgent ? 'جاري الإنشاء...' : 'إنشاء الوكيل'}
            </button>
            {agentError && <p role="alert" className="text-sm text-rose-200">{agentError}</p>}
            {createdAgent && (
              <div className="rounded-xl border border-emerald-400/40 bg-emerald-950/30 p-3 text-sm text-emerald-100 space-y-1" dir="ltr">
                <p>username: {createdAgent.username}</p>
                <p>password: {createdAgent.password}</p>
                <p className="break-all">api key: {createdAgent.token}</p>
                <p dir="rtl">احفظها الآن، لن تظهر مرة أخرى.</p>
              </div>
            )}
          </div>
          <AgentManagementPanel
            roomId={roomId}
            agents={roomMembers.filter(
              (m) => m.status === 'approved' && m.memberType === 'ai'
            )}
          />
        </section>
      )}
    </main>
  );
}
