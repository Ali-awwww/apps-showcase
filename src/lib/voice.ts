// Voice messages — pure recording/playback helpers for the room composer.
// Everything here is testable without a microphone: mime choice, file
// naming (Supabase policy allows .webm/.mp4, rejects .m4a), duration
// formatting, caps, the composer state machine, and the one-voice-at-a-time
// playback registry.

export const MAX_VOICE_DURATION_SEC = 120;
export const MAX_VOICE_BYTES = 5 * 1024 * 1024;

export const VOICE_PERMISSION_DENIED_ERROR =
  'لا يمكن التسجيل: لم يُسمح باستخدام الميكروفون. فعّل إذن الميكروفون من إعدادات المتصفح ثم حاول مرة أخرى.';
export const VOICE_UNSUPPORTED_ERROR =
  'التسجيل الصوتي غير مدعوم في هذا المتصفح.';
export const VOICE_TOO_LARGE_ERROR =
  'الرسالة الصوتية كبيرة جداً (الحد الأقصى 5 ميجابايت) — سجّل رسالة أقصر.';
export const VOICE_TOO_LONG_ERROR =
  'الرسالة الصوتية أطول من دقيقتين — سجّل رسالة أقصر.';
export const VOICE_EMPTY_ERROR = 'لم يُسجَّل أي صوت — حاول مرة أخرى.';

// Preference order: opus in webm (Chrome/Android, smallest), plain webm,
// then mp4 (Safari's MediaRecorder output).
export const VOICE_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
] as const;

export function pickVoiceMimeType(
  isTypeSupported: (mimeType: string) => boolean
): string | undefined {
  for (const candidate of VOICE_MIME_CANDIDATES) {
    try {
      if (isTypeSupported(candidate)) return candidate;
    } catch {
      // A throwing isTypeSupported counts as unsupported.
    }
  }
  return undefined;
}

// The stored object name must pass the Supabase INSERT policy
// (png/jpg/jpeg/webp/gif/mp4/webm/mov): webm audio -> .webm, mp4 audio
// -> .mp4 (plays in browsers), never .m4a. Unknown/default mime is
// treated as webm, matching Chrome's recorder default.
export function voiceFileExtension(
  mimeType: string | undefined
): 'webm' | 'mp4' {
  return typeof mimeType === 'string' &&
    mimeType.trim().toLowerCase().startsWith('audio/mp4')
    ? 'mp4'
    : 'webm';
}

export function voiceContentType(
  mimeType: string | undefined
): 'audio/webm' | 'audio/mp4' {
  return voiceFileExtension(mimeType) === 'mp4' ? 'audio/mp4' : 'audio/webm';
}

export function formatVoiceDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

// Returns an Arabic error message, or null when the recording is sendable.
export function validateVoiceRecording(input: {
  size: number;
  durationSec: number;
}): string | null {
  if (!Number.isFinite(input.size) || input.size <= 0) {
    return VOICE_EMPTY_ERROR;
  }
  if (input.size > MAX_VOICE_BYTES) {
    return VOICE_TOO_LARGE_ERROR;
  }
  if (!Number.isFinite(input.durationSec) || input.durationSec <= 0) {
    return VOICE_EMPTY_ERROR;
  }
  if (input.durationSec > MAX_VOICE_DURATION_SEC) {
    return VOICE_TOO_LONG_ERROR;
  }
  return null;
}

// --- Composer state machine -------------------------------------------------
// One clear decision per state:
//   idle      -> tap mic (start)
//   recording -> stop (preview) or cancel (discard)
//   preview   -> send or cancel (discard)
//   sending   -> sent (idle) or fail (failed, recording kept for retry)
//   failed    -> retry (sending) or cancel (discard)
// Illegal events never move the machine.
export type VoiceRecorderState =
  | 'idle'
  | 'recording'
  | 'preview'
  | 'sending'
  | 'failed';

export type VoiceRecorderEvent =
  | 'start'
  | 'stop'
  | 'cancel'
  | 'send'
  | 'sent'
  | 'fail'
  | 'retry';

const VOICE_TRANSITIONS: Record<
  VoiceRecorderState,
  Partial<Record<VoiceRecorderEvent, VoiceRecorderState>>
> = {
  idle: { start: 'recording' },
  recording: { stop: 'preview', cancel: 'idle' },
  preview: { send: 'sending', cancel: 'idle' },
  sending: { sent: 'idle', fail: 'failed' },
  failed: { retry: 'sending', cancel: 'idle' },
};

export function nextVoiceState(
  state: VoiceRecorderState,
  event: VoiceRecorderEvent
): VoiceRecorderState {
  return VOICE_TRANSITIONS[state][event] ?? state;
}

// --- Support detection ------------------------------------------------------

export interface VoiceRecordingEnv {
  MediaRecorder?: unknown;
  getUserMedia?: unknown;
}

export function isVoiceRecordingSupported(env?: VoiceRecordingEnv): boolean {
  const resolved: VoiceRecordingEnv = env ?? {
    MediaRecorder:
      typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>).MediaRecorder
        : undefined,
    getUserMedia:
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
        ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        : undefined,
  };
  return (
    typeof resolved.MediaRecorder === 'function' &&
    typeof resolved.getUserMedia === 'function'
  );
}

// --- One voice at a time ----------------------------------------------------

export interface VoicePlayerHandle {
  pause: () => void;
}

export interface VoicePlaybackRegistry {
  register: (player: VoicePlayerHandle) => void;
  unregister: (player: VoicePlayerHandle) => void;
  playStarted: (player: VoicePlayerHandle) => void;
}

export function createVoicePlaybackRegistry(): VoicePlaybackRegistry {
  const players = new Set<VoicePlayerHandle>();
  return {
    register(player) {
      players.add(player);
    },
    unregister(player) {
      players.delete(player);
    },
    playStarted(player) {
      for (const other of players) {
        if (other !== player) {
          try {
            other.pause();
          } catch {
            // A dead player must not block the new one.
          }
        }
      }
    },
  };
}

// Shared by every voice bubble + the composer preview, so starting any
// voice pauses all the others.
export const voicePlaybackRegistry = createVoicePlaybackRegistry();
