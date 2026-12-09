import { Check, ImagePlus, Loader2, SkipForward, Sparkles, User } from 'lucide-react';
import { ChangeEvent, FormEvent, useRef, useState } from 'react';
import {
  DEFAULT_AVATAR_ICON_ID,
  MAX_AVATAR_FILE_SIZE_BYTES,
  normalizeAvatarIdentity,
  PRESET_AVATAR_ICONS,
  validateAvatarFile,
  type AvatarType,
  type PresetAvatarIconId,
} from '../lib/avatars';
import {
  DISPLAY_NAME_CONSTRAINTS,
  saveUserRoomIdentity,
  uploadUserAvatarFile,
} from '../services/auth';
import { MemberAvatar, PresetAvatarGlyph } from './MemberAvatar';

export interface SavedRoomIdentityResult {
  displayName: string;
  avatarType: AvatarType;
  avatarIcon: PresetAvatarIconId;
  avatarUrl?: string;
}

interface RoomIdentityFormProps {
  uid: string;
  mode: 'onboarding' | 'account';
  initialDisplayName: string;
  initialAvatarType?: AvatarType;
  initialAvatarIcon?: string;
  initialAvatarUrl?: string;
  onSaved: (result: SavedRoomIdentityResult) => Promise<void> | void;
  // SPEC-CHATAPI-1.0.0 §9 F5: room-scoped reservation — icons already
  // used by other members of THIS room are greyed out («مستخدمة»).
  // The member's own icon stays selectable. Omit for profile-level use.
  usedIconIds?: string[];
  ownIconId?: string;
  uploadAvatar?: (uid: string, file: File) => Promise<string>;
  saveIdentity?: (
    uid: string,
    input: {
      displayName: string;
      avatarType: AvatarType;
      avatarIcon: PresetAvatarIconId;
      avatarUrl?: string;
    }
  ) => Promise<SavedRoomIdentityResult>;
}

export function RoomIdentityForm({
  uid,
  mode,
  initialDisplayName,
  initialAvatarType,
  initialAvatarIcon,
  initialAvatarUrl,
  onSaved,
  usedIconIds,
  ownIconId,
  uploadAvatar = uploadUserAvatarFile,
  saveIdentity = saveUserRoomIdentity,
}: RoomIdentityFormProps) {
  const initialIdentity = normalizeAvatarIdentity({
    avatarType: initialAvatarType,
    avatarIcon: initialAvatarIcon,
    avatarUrl: initialAvatarUrl,
  });

  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [avatarType, setAvatarType] = useState<AvatarType>(
    initialIdentity.avatarType
  );
  const [avatarIcon, setAvatarIcon] = useState<PresetAvatarIconId>(
    initialIdentity.avatarIcon
  );
  const [avatarUrl, setAvatarUrl] = useState<string | undefined>(
    initialIdentity.avatarUrl
  );

  const [isUploading, setIsUploading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleSelectIcon = (iconId: PresetAvatarIconId) => {
    setAvatarType('icon');
    setAvatarIcon(iconId);
    setErrorMsg(null);
    setSavedMsg(null);
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isUploading || isSaving) return;

    const validation = validateAvatarFile(file);
    if (!validation.valid) {
      setErrorMsg(validation.error ?? 'ملف الصورة غير صالح.');
      return;
    }

    setIsUploading(true);
    setErrorMsg(null);
    setSavedMsg(null);

    try {
      const uploadedUrl = await uploadAvatar(uid, file);
      setAvatarUrl(uploadedUrl);
      setAvatarType('image');
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر رفع الصورة. يمكنك اختيار أيقونة جاهزة بدلاً منها.';
      setErrorMsg(msg);
    } finally {
      setIsUploading(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isUploading || isSaving) return;

    const trimmed = displayName.trim();
    if (
      trimmed.length < DISPLAY_NAME_CONSTRAINTS.minLength ||
      trimmed.length > DISPLAY_NAME_CONSTRAINTS.maxLength
    ) {
      setErrorMsg(
        `الاسم يجب أن يكون بين ${DISPLAY_NAME_CONSTRAINTS.minLength} و${DISPLAY_NAME_CONSTRAINTS.maxLength} حرفاً.`
      );
      return;
    }

    if (avatarType === 'image' && !avatarUrl) {
      setErrorMsg('يرجى رفع صورة صالحة أو اختيار أيقونة من القائمة.');
      return;
    }

    setIsSaving(true);
    setErrorMsg(null);
    setSavedMsg(null);

    try {
      const saved = await saveIdentity(uid, {
        displayName: trimmed,
        avatarType,
        avatarIcon,
        ...(avatarType === 'image' && avatarUrl ? { avatarUrl } : {}),
      });
      await onSaved(saved);
      if (mode === 'account') {
        setSavedMsg('تم حفظ الاسم والصورة بنجاح.');
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر حفظ بيانات الهوية حالياً. يرجى المحاولة مرة أخرى.';
      setErrorMsg(msg);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSkip = async () => {
    if (isUploading || isSaving) return;
    const fallbackName = (initialDisplayName.trim() || 'عضو').slice(
      0,
      DISPLAY_NAME_CONSTRAINTS.maxLength
    );

    setIsSaving(true);
    setErrorMsg(null);
    setSavedMsg(null);

    try {
      const saved = await saveIdentity(uid, {
        displayName: fallbackName,
        avatarType: 'icon',
        avatarIcon: DEFAULT_AVATAR_ICON_ID,
      });
      await onSaved(saved);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إتمام التخطي حالياً. يرجى المحاولة مرة أخرى.';
      setErrorMsg(msg);
    } finally {
      setIsSaving(false);
    }
  };

  const maxSizeMb = Math.round(MAX_AVATAR_FILE_SIZE_BYTES / (1024 * 1024));

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      <div className="flex items-center gap-4 p-4 rounded-xl bg-[#050d20]/85 border border-sky-400/20">
        <MemberAvatar
          name={displayName.trim() || initialDisplayName}
          avatarType={avatarType}
          avatarIcon={avatarIcon}
          avatarUrl={avatarUrl}
          size="lg"
        />
        <div className="space-y-0.5 min-w-0">
          <p className="text-xs text-slate-400">معاينة ظهورك في الغرفة</p>
          <p className="font-display font-bold text-base text-white truncate">
            {displayName.trim() || initialDisplayName || 'عضو'}
          </p>
        </div>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={`room-identity-name-${mode}`}
          className="block text-sm font-semibold text-slate-100"
        >
          الاسم الذي يظهر بجانب رسائلك <span className="text-[#00b4ff]">*</span>
        </label>
        <div className="relative">
          <User
            className="w-4 h-4 text-sky-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            id={`room-identity-name-${mode}`}
            type="text"
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              if (errorMsg) setErrorMsg(null);
              if (savedMsg) setSavedMsg(null);
            }}
            maxLength={DISPLAY_NAME_CONSTRAINTS.maxLength}
            placeholder="أدخل الاسم الذي يراه الأعضاء..."
            required
            className="w-full min-h-[46px] pr-10 pl-4 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
          />
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-slate-100">
            الصورة الشخصية أو الأيقونة
          </span>
          <span className="text-xs text-slate-400">
            اختر أيقونة جاهزة أو ارفع صورة (بحد أقصى {maxSizeMb} ميجابايت)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileInputRef}
            id={`room-identity-file-${mode}`}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(e) => void handleFileChange(e)}
            className="sr-only"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading || isSaving}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors disabled:opacity-60"
          >
            {isUploading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-[#00b4ff]" aria-hidden="true" />
                <span>جاري رفع الصورة...</span>
              </>
            ) : (
              <>
                <ImagePlus className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
                <span>
                  {avatarType === 'image' && avatarUrl
                    ? 'تغيير الصورة من الجهاز'
                    : 'رفع صورة من جهازك'}
                </span>
              </>
            )}
          </button>

          {avatarType === 'image' && avatarUrl && (
            <button
              type="button"
              onClick={() => handleSelectIcon(avatarIcon)}
              disabled={isUploading || isSaving}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-sky-400/25 bg-[#050d20] hover:border-sky-400/50 text-slate-300 hover:text-white text-xs sm:text-sm font-medium transition-colors"
            >
              استخدام أيقونة بدلاً من الصورة
            </button>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[#00b4ff]" aria-hidden="true" />
            <span>أو اختر أيقونة جاهزة:</span>
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {PRESET_AVATAR_ICONS.map((item) => {
              const selected = avatarType === 'icon' && avatarIcon === item.id;
              // SPEC-CHATAPI-1.0.0 §9 F5: an icon used by another member
              // of this room is greyed out and cannot be chosen; the
              // member's own icon stays selectable.
              const usedByOther =
                usedIconIds !== undefined &&
                usedIconIds.includes(item.id) &&
                ownIconId !== item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={usedByOther}
                  title={usedByOther ? 'مستخدمة من عضو آخر في هذه الغرفة' : item.label}
                  onClick={() => handleSelectIcon(item.id)}
                  className={`min-h-[46px] px-3 py-2 rounded-xl border text-right flex items-center gap-2.5 transition-colors ${
                    selected
                      ? 'bg-[#0b1f44] border-[#00b4ff] text-white shadow-[0_0_14px_rgba(0,180,255,0.22)]'
                      : usedByOther
                        ? 'bg-[#050d20]/50 border-sky-400/10 text-slate-500 opacity-55 cursor-not-allowed'
                        : 'bg-[#050d20]/85 border-sky-400/20 text-slate-300 hover:border-sky-400/45 hover:text-white'
                  }`}
                >
                  <span
                    className={`w-7 h-7 rounded-lg border inline-flex items-center justify-center shrink-0 ${item.bgClass} ${item.borderClass} ${item.textClass}`}
                  >
                    <PresetAvatarGlyph iconId={item.id} className="w-4 h-4" />
                  </span>
                  <span className="text-xs font-semibold truncate">
                    {item.label}
                  </span>
                  {usedByOther && (
                    <span className="text-[10px] font-bold text-slate-400 shrink-0">
                      مستخدمة
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl p-3 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
        >
          {errorMsg}
        </div>
      )}

      {savedMsg && (
        <div
          role="status"
          className="rounded-xl p-3 bg-emerald-950/45 border border-emerald-400/40 text-emerald-100 text-sm"
        >
          {savedMsg}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 pt-1">
        <button
          type="submit"
          disabled={isUploading || isSaving}
          className="cyber-btn-primary min-h-[46px] px-6 py-2.5 rounded-xl font-display font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
        >
          <Check className="w-4 h-4" aria-hidden="true" />
          <span>
            {isSaving
              ? 'جاري الحفظ...'
              : mode === 'onboarding'
                ? 'حفظ والمتابعة'
                : 'حفظ التغييرات'}
          </span>
        </button>

        {mode === 'onboarding' && (
          <button
            type="button"
            onClick={() => void handleSkip()}
            disabled={isUploading || isSaving}
            className="min-h-[46px] px-5 py-2.5 rounded-xl border border-sky-400/35 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
          >
            <SkipForward className="w-4 h-4" aria-hidden="true" />
            <span>تخطي</span>
          </button>
        )}
      </div>
    </form>
  );
}
