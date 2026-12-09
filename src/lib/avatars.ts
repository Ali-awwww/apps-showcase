export const MAX_AVATAR_FILE_SIZE_BYTES = 2 * 1024 * 1024;
export const MAX_AVATAR_URL_LENGTH = 1000;

export type AvatarType = 'icon' | 'image';

export const PRESET_AVATAR_ICONS = [
  {
    id: 'shield',
    label: 'الدرع (افتراضي)',
    bgClass: 'bg-sky-500/20',
    textClass: 'text-sky-300',
    borderClass: 'border-sky-400/45',
  },
  {
    id: 'sparkles',
    label: 'نجم متألق',
    bgClass: 'bg-amber-500/20',
    textClass: 'text-amber-300',
    borderClass: 'border-amber-400/45',
  },
  {
    id: 'rocket',
    label: 'صاروخ',
    bgClass: 'bg-indigo-500/20',
    textClass: 'text-indigo-300',
    borderClass: 'border-indigo-400/45',
  },
  {
    id: 'cpu',
    label: 'تقني',
    bgClass: 'bg-cyan-500/20',
    textClass: 'text-cyan-300',
    borderClass: 'border-cyan-400/45',
  },
  {
    id: 'crown',
    label: 'تاج',
    bgClass: 'bg-yellow-500/20',
    textClass: 'text-yellow-300',
    borderClass: 'border-yellow-400/45',
  },
  {
    id: 'flame',
    label: 'شعلة',
    bgClass: 'bg-orange-500/20',
    textClass: 'text-orange-300',
    borderClass: 'border-orange-400/45',
  },
  {
    id: 'compass',
    label: 'بوصلة',
    bgClass: 'bg-emerald-500/20',
    textClass: 'text-emerald-300',
    borderClass: 'border-emerald-400/45',
  },
  {
    id: 'code',
    label: 'مبرمج',
    bgClass: 'bg-violet-500/20',
    textClass: 'text-violet-300',
    borderClass: 'border-violet-400/45',
  },
  // SPEC-CHATAPI-1.0.0 §9 F5 / Q6: the set grows 8 → 20 (lucide-react,
  // already installed) so a 9-member room can no longer exhaust it.
  {
    id: 'anchor',
    label: 'مرساة',
    bgClass: 'bg-teal-500/20',
    textClass: 'text-teal-300',
    borderClass: 'border-teal-400/45',
  },
  {
    id: 'bell',
    label: 'جرس',
    bgClass: 'bg-amber-500/20',
    textClass: 'text-amber-300',
    borderClass: 'border-amber-400/45',
  },
  {
    id: 'book',
    label: 'كتاب',
    bgClass: 'bg-emerald-500/20',
    textClass: 'text-emerald-300',
    borderClass: 'border-emerald-400/45',
  },
  {
    id: 'gem',
    label: 'جوهرة',
    bgClass: 'bg-fuchsia-500/20',
    textClass: 'text-fuchsia-300',
    borderClass: 'border-fuchsia-400/45',
  },
  {
    id: 'globe',
    label: 'كرة أرضية',
    bgClass: 'bg-sky-500/20',
    textClass: 'text-sky-300',
    borderClass: 'border-sky-400/45',
  },
  {
    id: 'heart',
    label: 'قلب',
    bgClass: 'bg-rose-500/20',
    textClass: 'text-rose-300',
    borderClass: 'border-rose-400/45',
  },
  {
    id: 'leaf',
    label: 'ورقة',
    bgClass: 'bg-lime-500/20',
    textClass: 'text-lime-300',
    borderClass: 'border-lime-400/45',
  },
  {
    id: 'moon',
    label: 'قمر',
    bgClass: 'bg-slate-500/20',
    textClass: 'text-slate-300',
    borderClass: 'border-slate-400/45',
  },
  {
    id: 'music',
    label: 'نغمة',
    bgClass: 'bg-pink-500/20',
    textClass: 'text-pink-300',
    borderClass: 'border-pink-400/45',
  },
  {
    id: 'star',
    label: 'نجمة',
    bgClass: 'bg-yellow-500/20',
    textClass: 'text-yellow-300',
    borderClass: 'border-yellow-400/45',
  },
  {
    id: 'sun',
    label: 'شمس',
    bgClass: 'bg-orange-500/20',
    textClass: 'text-orange-300',
    borderClass: 'border-orange-400/45',
  },
  {
    id: 'zap',
    label: 'برق',
    bgClass: 'bg-indigo-500/20',
    textClass: 'text-indigo-300',
    borderClass: 'border-indigo-400/45',
  },
] as const;

export type PresetAvatarIconId = (typeof PRESET_AVATAR_ICONS)[number]['id'];

export const DEFAULT_AVATAR_ICON_ID: PresetAvatarIconId = 'shield';

export interface AvatarIdentity {
  avatarType: AvatarType;
  avatarIcon: PresetAvatarIconId;
  avatarUrl?: string;
}

export function isPresetAvatarIconId(value: unknown): value is PresetAvatarIconId {
  return (
    typeof value === 'string' &&
    PRESET_AVATAR_ICONS.some((item) => item.id === value)
  );
}

export function sanitizeAvatarUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_AVATAR_URL_LENGTH) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function normalizeAvatarIdentity(input?: {
  avatarType?: unknown;
  avatarIcon?: unknown;
  avatarUrl?: unknown;
}): AvatarIdentity {
  const safeIcon = isPresetAvatarIconId(input?.avatarIcon)
    ? input.avatarIcon
    : DEFAULT_AVATAR_ICON_ID;
  const safeUrl = sanitizeAvatarUrl(input?.avatarUrl);

  if (
    (input?.avatarType === 'image' || (!input?.avatarType && safeUrl)) &&
    safeUrl
  ) {
    return {
      avatarType: 'image',
      avatarIcon: safeIcon,
      avatarUrl: safeUrl,
    };
  }

  return {
    avatarType: 'icon',
    avatarIcon: safeIcon,
  };
}

export function getPresetAvatarMeta(iconId?: unknown) {
  const id = isPresetAvatarIconId(iconId) ? iconId : DEFAULT_AVATAR_ICON_ID;
  return (
    PRESET_AVATAR_ICONS.find((item) => item.id === id) ?? PRESET_AVATAR_ICONS[0]
  );
}

export function validateAvatarFile(file: {
  name?: string;
  type?: string;
  size?: number;
}): { valid: boolean; error?: string } {
  const mime = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
  const size = typeof file.size === 'number' ? file.size : 0;

  if (!mime.startsWith('image/')) {
    return {
      valid: false,
      error: 'يرجى اختيار ملف صورة صالح (PNG أو JPG أو WEBP).',
    };
  }
  if (size <= 0) {
    return {
      valid: false,
      error: 'ملف الصورة فارغ أو غير صالح.',
    };
  }
  if (size > MAX_AVATAR_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error: 'حجم الصورة يتجاوز الحد الأقصى المسموح به (2 ميجابايت).',
    };
  }
  return { valid: true };
}

export interface RoomIdentityProfileLike {
  displayName?: string;
  roomProfileCompleted?: boolean;
  avatarType?: AvatarType;
  avatarIcon?: string;
  avatarUrl?: string;
}

/**
 * Returns true once the user has completed (or explicitly skipped) the
 * one-time room name + avatar setup step, or already has a configured avatar.
 */
export function hasCompletedRoomProfile(
  profile?: RoomIdentityProfileLike | null
): boolean {
  if (!profile) return false;
  if (profile.roomProfileCompleted === true) {
    return Boolean(profile.displayName?.trim());
  }
  return Boolean(
    profile.displayName?.trim() &&
      (sanitizeAvatarUrl(profile.avatarUrl) ||
        isPresetAvatarIconId(profile.avatarIcon))
  );
}
