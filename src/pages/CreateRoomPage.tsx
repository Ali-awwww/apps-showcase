import {
  ArrowRight,
  KeyRound,
  Plus,
  PlusCircle,
  Shield,
  Sparkles,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { AuthGatePanel } from '../components/AuthGatePanel';
import { SuspendedAccountNotice } from '../components/SuspendedAccountNotice';
import {
  isAuthenticatedSession,
  isSuspendedSession,
  type AuthSessionState,
} from '../services/auth';
import {
  createRoom,
  DEFAULT_ROOM_RANKS,
  generateRoomCode,
  MESSAGE_CONSTRAINTS,
  normalizeRoomCode,
  ROOM_CONSTRAINTS,
  type AllowedMemberDraft,
} from '../services/rooms';

import type { AvatarType, PresetAvatarIconId } from '../lib/avatars';

export interface CreatedRoomPayload {
  roomId: string;
  name: string;
  description: string | null;
  code: string;
  creatorToken: string;
  creatorMemberId: string;
  creatorName: string;
  creatorAvatarType?: AvatarType;
  creatorAvatarIcon?: PresetAvatarIconId;
  creatorAvatarUrl?: string;
  ranks: string[];
}

interface CreateRoomPageProps {
  authSession: AuthSessionState;
  onBackHome: () => void;
  onBackRooms: () => void;
  onRoomCreated: (room: CreatedRoomPayload) => void;
}

export function CreateRoomPage({
  authSession,
  onBackRooms,
  onRoomCreated,
}: CreateRoomPageProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [code, setCode] = useState('');
  const [creatorName, setCreatorName] = useState(
    () => authSession.profile?.displayName || 'منشئ الغرفة'
  );
  const [creatorNameEdited, setCreatorNameEdited] = useState(false);

  const [ranks, setRanks] = useState<string[]>([...DEFAULT_ROOM_RANKS]);
  const [newRankInput, setNewRankInput] = useState('');

  const [allowedMembers, setAllowedMembers] = useState<AllowedMemberDraft[]>([]);
  const [memberNameInput, setMemberNameInput] = useState('');
  const [memberRankInput, setMemberRankInput] = useState<string>(
    DEFAULT_ROOM_RANKS[DEFAULT_ROOM_RANKS.length - 1]
  );

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!creatorNameEdited && authSession.profile?.displayName) {
      setCreatorName(authSession.profile.displayName);
    }
  }, [authSession.profile?.displayName, creatorNameEdited]);

  const handleGenerateCode = () => {
    setCode(generateRoomCode(8));
    setErrorMsg(null);
  };

  const handleAddRank = () => {
    const trimmed = newRankInput.trim();
    if (!trimmed) return;
    if (trimmed.length > ROOM_CONSTRAINTS.rankMaxLength) {
      setErrorMsg(`اسم الرتبة يجب ألا يتجاوز ${ROOM_CONSTRAINTS.rankMaxLength} حرفاً.`);
      return;
    }
    if (ranks.length >= ROOM_CONSTRAINTS.ranksMaxCount) {
      setErrorMsg(`الحد الأقصى للرتب هو ${ROOM_CONSTRAINTS.ranksMaxCount} رتبة.`);
      return;
    }
    if (ranks.some((r) => r.toLowerCase() === trimmed.toLowerCase())) {
      setErrorMsg('هذه الرتبة مضافة بالفعل.');
      return;
    }
    const nextRanks = [...ranks, trimmed];
    setRanks(nextRanks);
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

  const handleRemoveAllowedMember = (memberName: string) => {
    setAllowedMembers((prev) => prev.filter((m) => m.name !== memberName));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const trimmedName = name.trim();
    const trimmedDesc = description.trim();
    const normalizedCode = normalizeRoomCode(code);
    const trimmedCreator = creatorName.trim() || 'منشئ الغرفة';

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

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const created = await createRoom({
        name: trimmedName,
        description: trimmedDesc || undefined,
        code: normalizedCode,
        creatorName: trimmedCreator,
        creatorAvatarType: authSession.profile?.avatarType,
        creatorAvatarIcon: authSession.profile?.avatarIcon,
        creatorAvatarUrl: authSession.profile?.avatarUrl,
        ranks,
        allowedMembers,
      });
      onRoomCreated({
        roomId: created.roomId,
        name: trimmedName,
        description: trimmedDesc || null,
        code: normalizedCode,
        creatorToken: created.creatorToken,
        creatorMemberId: created.creatorMemberId,
        creatorName: created.creatorName,
        creatorAvatarType: authSession.profile?.avatarType,
        creatorAvatarIcon: authSession.profile?.avatarIcon,
        creatorAvatarUrl: authSession.profile?.avatarUrl,
        ranks: created.ranks,
      });
    } catch (err) {
      let msg = 'تعذر إنشاء الغرفة حالياً. يرجى المحاولة مرة أخرى.';
      if (err instanceof Error && err.message) {
        try {
          const parsed = JSON.parse(err.message) as { error?: string };
          if (parsed?.error) {
            msg = `تعذر إنشاء الغرفة: ${parsed.error}`;
          }
        } catch {
          msg = err.message;
        }
      }
      setErrorMsg(msg);
      setIsSubmitting(false);
    }
  };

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
            onClick={onBackRooms}
            className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
            <span>العودة إلى غرف الدردشة</span>
          </button>
        </div>

        <AuthGatePanel
          authSession={authSession}
          title="تسجيل الدخول لإنشاء غرفة"
          subtitle="يلزم تسجيل الدخول بحسابك لإنشاء غرفة جديدة وحفظ إدارتها معك عبر جميع أجهزتك."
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
    <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
      <div className="mb-6">
        <button
          type="button"
          onClick={onBackRooms}
          className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
        >
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
          <span>العودة إلى غرف الدردشة</span>
        </button>
      </div>

      <section className="cyber-card rounded-2xl p-6 sm:p-8 relative overflow-hidden">
        <div
          className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
          aria-hidden="true"
        />

        <div className="space-y-2 mb-6">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
            إنشاء غرفة جديدة
          </h1>
          <p className="text-sm sm:text-base text-slate-300">
            أنشئ غرفة محادثة محمية برمز دخول ونظام رتب، وحدد الأعضاء المسموح لهم
            أو استقبل طلبات الدخول للموافقة عليها.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6" noValidate>
          <div className="space-y-2">
            <label
              htmlFor="room-name-input"
              className="block text-sm font-semibold text-slate-100"
            >
              اسم الغرفة <span className="text-[#00b4ff]">*</span>
            </label>
            <input
              id="room-name-input"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              maxLength={ROOM_CONSTRAINTS.nameMaxLength}
              placeholder="مثال: غرفة نقاش المشروع"
              required
              className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="room-description-input"
              className="block text-sm font-semibold text-slate-100"
            >
              وصف قصير <span className="text-xs font-normal text-slate-400">(اختياري)</span>
            </label>
            <textarea
              id="room-description-input"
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label
                htmlFor="room-creator-name-input"
                className="block text-sm font-semibold text-slate-100"
              >
                اسمك كمنشئ للغرفة
              </label>
              <input
                id="room-creator-name-input"
                type="text"
                value={creatorName}
                onChange={(e) => {
                  setCreatorName(e.target.value);
                  setCreatorNameEdited(true);
                }}
                maxLength={MESSAGE_CONSTRAINTS.senderNameMaxLength}
                placeholder="مثال: أبو معاذ"
                className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
              />
              <p className="text-xs text-slate-400">
                تُمنح تلقائياً أول رتبة في القائمة ({ranks[0]}).
              </p>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="room-code-input"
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
                    id="room-code-input"
                    type="text"
                    dir="ltr"
                    value={code}
                    onChange={(e) => {
                      setCode(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    maxLength={ROOM_CONSTRAINTS.codeMaxLength}
                    placeholder="أدخل رمزاً..."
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
            </div>
          </div>

          {/* Ranks list */}
          <div className="pt-4 border-t border-sky-400/15 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Shield className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
              <span>قائمة الرتب في الغرفة <span className="text-[#00b4ff]">*</span></span>
            </div>
            <p className="text-xs text-slate-400">
              يختار الزائر رتبته من هذه القائمة عند تقديم طلب الدخول (الأولى هي رتبة المنشئ).
            </p>

            <div className="flex flex-wrap gap-2">
              {ranks.map((rank, idx) => (
                <div
                  key={rank}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-sm text-slate-100"
                >
                  <span className="text-xs text-sky-400 font-mono-tabular">{idx + 1}.</span>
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
              <label htmlFor="new-rank-input" className="sr-only">
                إضافة رتبة جديدة
              </label>
              <input
                id="new-rank-input"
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
                placeholder="أضف رتبة جديدة (مثلاً: ضيف)..."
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

          {/* Pre-allowed members */}
          <div className="pt-4 border-t border-sky-400/15 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <UserPlus className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
              <span>
                أسماء الأعضاء المسموح لهم{' '}
                <span className="text-xs font-normal text-slate-400">(اختياري)</span>
              </span>
            </div>
            <p className="text-xs text-slate-400">
              الأعضاء المضافون هنا يدخلون مباشرة بالرمز دون انتظار موافقة، ويمكنك تعديل رتبهم أو إخراجهم لاحقاً.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
              <label htmlFor="allowed-member-name" className="sr-only">
                اسم العضو المسموح له
              </label>
              <input
                id="allowed-member-name"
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

              <label htmlFor="allowed-member-rank" className="sr-only">
                رتبة العضو
              </label>
              <select
                id="allowed-member-rank"
                value={ranks.includes(memberRankInput) ? memberRankInput : ranks[ranks.length - 1]}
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
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/20 text-sm"
                  >
                    <div className="flex items-center gap-2 text-slate-100">
                      <span className="font-semibold">{m.name}</span>
                      <span className="text-slate-500" aria-hidden="true">·</span>
                      <span className="text-sky-300 text-xs">{m.rank}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveAllowedMember(m.name)}
                      aria-label={`إزالة ${m.name}`}
                      className="text-slate-400 hover:text-rose-300 transition-colors p-1"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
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

          <button
            type="submit"
            disabled={isSubmitting}
            className="cyber-btn-primary w-full min-h-[50px] px-6 py-3 rounded-xl font-display font-bold text-base inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <PlusCircle className="w-5 h-5" aria-hidden="true" />
            <span>{isSubmitting ? 'جاري إنشاء الغرفة...' : 'إنشاء الغرفة'}</span>
          </button>
        </form>
      </section>
    </main>
  );
}
