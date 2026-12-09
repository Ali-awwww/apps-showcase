import {
  Anchor,
  Bell,
  Book,
  Code2,
  Compass,
  Cpu,
  Crown,
  Flame,
  Gem,
  Globe,
  Heart,
  Leaf,
  Moon,
  Music,
  Rocket,
  Shield,
  Sparkles,
  Star,
  Sun,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import {
  getPresetAvatarMeta,
  normalizeAvatarIdentity,
  type AvatarType,
  type PresetAvatarIconId,
} from '../lib/avatars';

interface MemberAvatarProps {
  name?: string;
  avatarType?: AvatarType | string | null;
  avatarIcon?: string | null;
  avatarUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  online?: boolean;
  className?: string;
}

const SIZE_CLASSES = {
  xs: 'w-6 h-6 rounded-lg',
  sm: 'w-8 h-8 rounded-xl',
  md: 'w-10 h-10 rounded-xl',
  lg: 'w-12 h-12 rounded-2xl',
} as const;

const ICON_SIZE_CLASSES = {
  xs: 'w-3.5 h-3.5',
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-6 h-6',
} as const;

export function PresetAvatarGlyph({
  iconId,
  className = 'w-4 h-4',
}: {
  iconId: PresetAvatarIconId;
  className?: string;
}) {
  switch (iconId) {
    case 'sparkles':
      return <Sparkles className={className} aria-hidden="true" />;
    case 'rocket':
      return <Rocket className={className} aria-hidden="true" />;
    case 'cpu':
      return <Cpu className={className} aria-hidden="true" />;
    case 'crown':
      return <Crown className={className} aria-hidden="true" />;
    case 'flame':
      return <Flame className={className} aria-hidden="true" />;
    case 'compass':
      return <Compass className={className} aria-hidden="true" />;
    case 'code':
      return <Code2 className={className} aria-hidden="true" />;
    case 'anchor':
      return <Anchor className={className} aria-hidden="true" />;
    case 'bell':
      return <Bell className={className} aria-hidden="true" />;
    case 'book':
      return <Book className={className} aria-hidden="true" />;
    case 'gem':
      return <Gem className={className} aria-hidden="true" />;
    case 'globe':
      return <Globe className={className} aria-hidden="true" />;
    case 'heart':
      return <Heart className={className} aria-hidden="true" />;
    case 'leaf':
      return <Leaf className={className} aria-hidden="true" />;
    case 'moon':
      return <Moon className={className} aria-hidden="true" />;
    case 'music':
      return <Music className={className} aria-hidden="true" />;
    case 'star':
      return <Star className={className} aria-hidden="true" />;
    case 'sun':
      return <Sun className={className} aria-hidden="true" />;
    case 'zap':
      return <Zap className={className} aria-hidden="true" />;
    case 'shield':
    default:
      return <Shield className={className} aria-hidden="true" />;
  }
}

export function MemberAvatar({
  name = '',
  avatarType,
  avatarIcon,
  avatarUrl,
  size = 'sm',
  online = false,
  className = '',
}: MemberAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const normalized = normalizeAvatarIdentity({
    avatarType,
    avatarIcon,
    avatarUrl,
  });
  const meta = getPresetAvatarMeta(normalized.avatarIcon);
  const showImage =
    normalized.avatarType === 'image' && Boolean(normalized.avatarUrl) && !imgFailed;

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 border ${SIZE_CLASSES[size]} ${
        showImage
          ? 'border-sky-400/45 bg-[#050d20] overflow-hidden'
          : `${meta.bgClass} ${meta.borderClass} ${meta.textClass}`
      } ${className}`}
    >
      {showImage ? (
        <img
          src={normalized.avatarUrl}
          alt={name ? `صورة ${name}` : 'صورة العضو'}
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <PresetAvatarGlyph
          iconId={meta.id}
          className={ICON_SIZE_CLASSES[size]}
        />
      )}

      {online && (
        <span
          data-online-dot="true"
          title="متواجد الآن"
          className="absolute -bottom-0.5 -left-0.5 w-3 h-3 rounded-full bg-emerald-400 border-2 border-[#050d20] shadow-[0_0_8px_rgba(52,211,153,0.9)]"
        />
      )}
    </span>
  );
}
