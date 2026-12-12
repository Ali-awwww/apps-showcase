import { Pause, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  formatVoiceDuration,
  voicePlaybackRegistry,
  type VoicePlayerHandle,
} from '../lib/voice';

interface VoiceMessageBubbleProps {
  src: string;
  // Recorded length when the API carries it; otherwise the bubble reads
  // it from the audio metadata (with the Chrome webm Infinity fix).
  durationSec?: number;
  caption?: string;
}

// One voice bubble: play/pause, progress (click to seek), duration label.
// Starting playback pauses every other voice (shared registry). A load
// failure shows a clear Arabic fallback instead of a dead player.
export function VoiceMessageBubble({
  src,
  durationSec,
  caption,
}: VoiceMessageBubbleProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentSec, setCurrentSec] = useState(0);
  const [totalSec, setTotalSec] = useState<number>(
    durationSec && durationSec > 0 ? durationSec : 0
  );
  const [failed, setFailed] = useState(false);
  // Guards the Infinity-duration seek trick so it runs once, pre-play.
  const durationFixTriedRef = useRef(false);

  // One stable handle per bubble: the registry pauses every OTHER
  // handle when this one starts, so identity must not change per click.
  const handleRef = useRef<VoicePlayerHandle>({
    pause: () => {
      audioRef.current?.pause();
    },
  });

  useEffect(() => {
    const handle = handleRef.current;
    voicePlaybackRegistry.register(handle);
    return () => {
      voicePlaybackRegistry.unregister(handle);
      audioRef.current?.pause();
    };
  }, []);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio || failed) return;
    if (audio.paused) {
      voicePlaybackRegistry.playStarted(handleRef.current);
      void audio.play().catch(() => setFailed(true));
    } else {
      audio.pause();
    }
  };

  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      setTotalSec((prev) => (prev > 0 ? prev : audio.duration));
      return;
    }
    // Chrome MediaRecorder webm reports duration === Infinity until the
    // playhead seeks near the end; do that once (before first play) and
    // read the real duration from durationchange.
    if (
      !durationFixTriedRef.current &&
      audio.duration === Number.POSITIVE_INFINITY
    ) {
      durationFixTriedRef.current = true;
      try {
        audio.currentTime = Number.MAX_SAFE_INTEGER;
      } catch {
        // Seeking is best-effort; the label falls back to elapsed time.
      }
    }
  };

  const handleDurationChange = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      setTotalSec((prev) => (prev > 0 ? prev : audio.duration));
      if (audio.paused && audio.currentTime > audio.duration) {
        audio.currentTime = 0;
        setCurrentSec(0);
      }
    }
  };

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    if (!audio || failed || totalSec <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    // RTL page: the bar fills from the right, so measure from the right.
    const ratio = Math.min(
      1,
      Math.max(0, (rect.right - e.clientX) / rect.width)
    );
    audio.currentTime = ratio * totalSec;
    setCurrentSec(audio.currentTime);
  };

  const progressPct =
    totalSec > 0 ? Math.min(100, (currentSec / totalSec) * 100) : 0;
  const shownSec = isPlaying || currentSec > 0 ? currentSec : totalSec;

  if (failed) {
    return (
      <div className="pt-1" data-message-media="audio">
        <p className="inline-flex items-center gap-2 rounded-xl border border-rose-400/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          تعذر تشغيل الرسالة الصوتية
        </p>
      </div>
    );
  }

  return (
    <div className="pt-1" data-message-media="audio">
      <div className="flex items-center gap-2.5 rounded-xl border border-sky-400/25 bg-[#030712] px-2.5 py-2 max-w-sm">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={isPlaying ? 'إيقاف الرسالة الصوتية' : 'تشغيل الرسالة الصوتية'}
          className="min-h-[44px] min-w-[44px] shrink-0 inline-flex items-center justify-center rounded-full bg-[#00b4ff]/15 border border-sky-400/40 text-sky-200 hover:text-white hover:bg-[#00b4ff]/25 transition-colors"
        >
          {isPlaying ? (
            <Pause className="w-5 h-5" aria-hidden="true" />
          ) : (
            <Play className="w-5 h-5" aria-hidden="true" />
          )}
        </button>
        <div className="flex-1 min-w-0 space-y-1">
          <div
            role="progressbar"
            aria-label="تقدّم تشغيل الرسالة الصوتية"
            aria-valuemin={0}
            aria-valuemax={Math.round(totalSec)}
            aria-valuenow={Math.round(currentSec)}
            onClick={handleSeek}
            className="h-2 w-full rounded-full bg-sky-400/15 overflow-hidden cursor-pointer"
          >
            <div
              className="h-full bg-[#00b4ff] transition-[width] duration-150 ms-auto"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>رسالة صوتية</span>
            <span className="font-mono-tabular" dir="ltr">
              {formatVoiceDuration(shownSec)}
              {totalSec > 0 && (isPlaying || currentSec > 0)
                ? ` / ${formatVoiceDuration(totalSec)}`
                : ''}
            </span>
          </div>
        </div>
        <audio
          ref={audioRef}
          src={src}
          preload="metadata"
          aria-label={caption?.trim() || 'رسالة صوتية مرفقة في الغرفة'}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => {
            setIsPlaying(false);
            setCurrentSec(0);
          }}
          onTimeUpdate={() => {
            const audio = audioRef.current;
            if (audio && Number.isFinite(audio.currentTime)) {
              setCurrentSec(audio.currentTime);
            }
          }}
          onLoadedMetadata={handleLoadedMetadata}
          onDurationChange={handleDurationChange}
          onError={() => setFailed(true)}
          className="hidden"
        />
      </div>
    </div>
  );
}
