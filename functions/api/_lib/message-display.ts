// Voice messages — one display-text rule for every surface that shows a
// message without rendering its media: push notification body, webhook
// payload text (which the inbox stores verbatim). The stored message text
// stays empty for a voice-only message; only the display text falls back.
// Image/video behaviour is unchanged (empty text stays empty).

export const VOICE_MESSAGE_DISPLAY_TEXT = 'رسالة صوتية';

export function messageDisplayText(message: {
  text?: string;
  mediaType?: string;
}): string {
  const text = typeof message.text === 'string' ? message.text : '';
  if (text.trim()) return text;
  if (message.mediaType === 'audio') return VOICE_MESSAGE_DISPLAY_TEXT;
  return text;
}

// A stored mediaDurationSec is only surfaced when it is a valid voice
// duration (finite number, 0 < x <= 120) — same rule the send path
// enforces, re-checked on read so a legacy/foreign row can never leak a
// nonsense duration into the API shape.
export function validMediaDurationSec(raw: unknown): number | undefined {
  return typeof raw === 'number' &&
    Number.isFinite(raw) &&
    raw > 0 &&
    raw <= 120
    ? raw
    : undefined;
}
