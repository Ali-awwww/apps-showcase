import { sanitizeHttpsMediaUrl, type RoomMediaType } from '../lib/media';
import { VoiceMessageBubble } from './VoiceMessageBubble';

interface RoomMessageMediaProps {
  mediaType?: RoomMediaType;
  mediaUrl?: string;
  mediaThumbUrl?: string;
  mediaDurationSec?: number;
  caption?: string;
}

export function RoomMessageMedia({
  mediaType,
  mediaUrl,
  mediaThumbUrl,
  mediaDurationSec,
  caption,
}: RoomMessageMediaProps) {
  const safeMediaUrl = sanitizeHttpsMediaUrl(mediaUrl);
  if (
    !safeMediaUrl ||
    (mediaType !== 'image' && mediaType !== 'video' && mediaType !== 'audio')
  ) {
    return null;
  }

  if (mediaType === 'audio') {
    return (
      <VoiceMessageBubble
        src={safeMediaUrl}
        durationSec={mediaDurationSec}
        caption={caption}
      />
    );
  }

  const safeThumbUrl =
    mediaType === 'video' ? sanitizeHttpsMediaUrl(mediaThumbUrl) : undefined;

  if (mediaType === 'image') {
    return (
      <div className="pt-1" data-message-media="image">
        <a
          href={safeMediaUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block max-w-full rounded-xl overflow-hidden border border-sky-400/25 bg-[#030712] hover:border-[#00b4ff] transition-colors"
          aria-label="عرض الصورة بالحجم الكامل"
        >
          <img
            src={safeMediaUrl}
            alt={caption?.trim() || 'صورة مرفقة في الغرفة'}
            loading="lazy"
            className="max-h-[380px] w-auto max-w-full object-contain block"
          />
        </a>
      </div>
    );
  }

  return (
    <div className="pt-1" data-message-media="video">
      <video
        src={safeMediaUrl}
        poster={safeThumbUrl}
        controls
        playsInline
        preload="metadata"
        aria-label={caption?.trim() || 'مقطع فيديو مرفق في الغرفة'}
        className="w-full max-w-md max-h-[380px] rounded-xl border border-sky-400/25 bg-black block"
      />
    </div>
  );
}
