import {
  ArrowRight,
  KeyRound,
  PlusCircle,
  Sparkles,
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
  generateRoomCode,
  MESSAGE_CONSTRAINTS,
  normalizeRoomCode,
  ROOM_CONSTRAINTS,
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
            أنشئ غرفة محادثة برمز دخول، واستقبل طلبات الدخول للموافقة عليها.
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
