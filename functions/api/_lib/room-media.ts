// Room media upload proxy: browser -> our domain -> Supabase Storage.
// Direct browser->Supabase uploads fail/stick for users whose VPN
// mishandles the storage host, while the site domain works. The anon
// INSERT policy on bucket room-media allows the forward; membership is
// enforced here before any byte reaches storage.
import { isApprovedMemberOrCreator } from './membership.ts';
import { resolveKv } from './kv-d1.ts';
import {
  resolveChatStore,
  sha256Hex,
  verifyCaller,
  type GuardDeps,
} from './notify-guard.ts';

export const ROOM_MEDIA_BUCKET = 'room-media';
// Public project URL (same value the client bundle carries as
// VITE_SUPABASE_URL); env overrides when present.
const DEFAULT_SUPABASE_URL = 'https://rfielbpyvgcpqqebmtgd.supabase.co';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 10 * 1024 * 1024;
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;

// Extensions the bucket INSERT policy accepts. The stored
// Content-Type is derived from this table server-side ONLY: the
// client-supplied file type is ignored, so an allowed extension can
// never be stored (and later served) as e.g. text/html.
const ALLOWED: Record<
  string,
  { kind: 'image' | 'video' | 'audio'; max: number; contentType: string }
> = {
  png: { kind: 'image', max: MAX_IMAGE_BYTES, contentType: 'image/png' },
  jpg: { kind: 'image', max: MAX_IMAGE_BYTES, contentType: 'image/jpeg' },
  jpeg: { kind: 'image', max: MAX_IMAGE_BYTES, contentType: 'image/jpeg' },
  webp: { kind: 'image', max: MAX_IMAGE_BYTES, contentType: 'image/webp' },
  gif: { kind: 'image', max: MAX_IMAGE_BYTES, contentType: 'image/gif' },
  mp4: { kind: 'video', max: MAX_VIDEO_BYTES, contentType: 'video/mp4' },
  webm: { kind: 'video', max: MAX_VIDEO_BYTES, contentType: 'video/webm' },
  mov: { kind: 'video', max: MAX_VIDEO_BYTES, contentType: 'video/quicktime' },
  mp3: { kind: 'audio', max: MAX_AUDIO_BYTES, contentType: 'audio/mpeg' },
  ogg: { kind: 'audio', max: MAX_AUDIO_BYTES, contentType: 'audio/ogg' },
  wav: { kind: 'audio', max: MAX_AUDIO_BYTES, contentType: 'audio/wav' },
};

// Per-user upload cap. checkCoarseRateLimit's 2s spacing alone would
// still allow ~1,800 uploads/hour of up to 10MB each, so uploads get
// a fixed-window hourly counter in the same D1-backed KV store the
// other limiters use. 20/hour covers normal use (a video message is
// 2 uploads: clip + thumbnail) while bounding storage abuse.
export const ROOM_MEDIA_UPLOAD_LIMIT_PER_HOUR = 40; // incl. client auto-retry
const UPLOAD_WINDOW_MS = 60 * 60 * 1000;

export interface RoomMediaDeps extends GuardDeps {
  fetchImpl?: typeof fetch;
  uuid?: () => string;
}

function fail(status: number, error: string) {
  return { status, payload: { ok: false, error } };
}

// The platform storage base URL: env override, else the default
// project. URL validation must NOT require an anon key (a read/write
// guard that only works when storage is fully configured would fail
// open exactly when it is not), so this is separate from
// supabaseStorageConfig below.
export function roomMediaStorageBaseUrl(env: any): string {
  return String(
    env?.SUPABASE_URL || env?.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL
  ).replace(/\/+$/, '');
}

const ROOM_MEDIA_PUBLIC_PREFIX = `/storage/v1/object/public/${ROOM_MEDIA_BUCKET}/`;
const MAX_ROOM_MEDIA_URL_LENGTH = 1000;

// SPEC-MEDIAURL-1.0.0 — a room-media URL is valid only when it points
// at the platform's own storage bucket. Accepting any https URL let a
// member make every viewer's browser load media straight from the
// member's server (viewer IP/timing leak, upload controls bypassed).
// Rules: https only, no credentials, origin exactly the storage base
// (env override or default), public room-media path with a non-empty
// remainder, and no dot/slash segments after percent-decoding (the URL
// parser already normalises literal `..`/`%2e%2e`; `..%2f` survives
// parsing and is caught here). Returns the normalised URL or undefined.
export function sanitizeRoomMediaUrl(env: any, raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ROOM_MEDIA_URL_LENGTH) return undefined;
  if (/[\s\\\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  let base: URL;
  let parsed: URL;
  try {
    base = new URL(roomMediaStorageBaseUrl(env));
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (base.protocol !== 'https:' || parsed.protocol !== 'https:') {
    return undefined;
  }
  if (parsed.username || parsed.password) return undefined;
  if (parsed.origin !== base.origin) return undefined;
  if (!parsed.pathname.startsWith(ROOM_MEDIA_PUBLIC_PREFIX)) return undefined;
  const rest = parsed.pathname.slice(ROOM_MEDIA_PUBLIC_PREFIX.length);
  if (!rest.replace(/\//g, '')) return undefined;
  for (const segment of rest.split('/')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return undefined;
    }
    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\')
    ) {
      return undefined;
    }
  }
  return parsed.toString();
}

export function supabaseStorageConfig(env: any): { url: string; anonKey: string } | null {
  const url = roomMediaStorageBaseUrl(env);
  const anonKey = String(
    env?.SUPABASE_ANON_KEY || env?.SUPABASE_KEY || env?.VITE_SUPABASE_ANON_KEY || ''
  ).trim();
  if (!anonKey) return null;
  try {
    if (new URL(url).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return { url, anonKey };
}

// Fixed-window hourly counter per user. Fail-open like every other
// limiter here (SPEC-ROOMMSGS-1.0.0 §3.1): no KV bound, or any KV
// error, allows the upload — a store outage must not brick media.
// The attempt is counted before forwarding, so hammering a failing
// storage endpoint still consumes quota. Get+put is not atomic
// (same soft-guard trade-off as the message counters).
async function checkUploadRateLimit(
  env: any,
  deps: RoomMediaDeps,
  uid: string
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const kv = deps.kv ?? resolveKv(env);
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  const nowMs = deps.nowMs ?? Date.now();
  const bucket = Math.floor(nowMs / UPLOAD_WINDOW_MS);
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil(((bucket + 1) * UPLOAD_WINDOW_MS - nowMs) / 1000)
  );
  try {
    const key = `room-media-uploads:${await sha256Hex(`uid:${uid}`)}:${bucket}`;
    const raw = await kv.get(key);
    const count = raw ? Number(raw) || 0 : 0;
    if (count >= ROOM_MEDIA_UPLOAD_LIMIT_PER_HOUR) {
      return { allowed: false, retryAfterSeconds };
    }
    await kv.put(key, String(count + 1), {
      expirationTtl: Math.max(60, retryAfterSeconds),
    });
    return { allowed: true, retryAfterSeconds: 0 };
  } catch {
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

function sanitizeFileName(raw: string, ext: string): string {
  const stem = raw.replace(/\.[^.]*$/, '').toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'media';
  return `${stem}.${ext}`;
}

export async function handleRoomMediaUpload(
  env: any,
  input: { authHeader: string | null | undefined; formData: FormData },
  deps: RoomMediaDeps = {}
): Promise<{
  status: number;
  payload: Record<string, unknown>;
  retryAfterSeconds?: number;
}> {
  const roomId = String(input.formData.get('roomId') ?? '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(roomId)) {
    return fail(400, 'معرّف الغرفة غير صالح.');
  }
  const file = input.formData.get('file');
  if (!file || typeof file === 'string' || typeof (file as File).arrayBuffer !== 'function') {
    return fail(400, 'يرجى إرفاق ملف صالح.');
  }
  const blob = file as File;
  const rawName = String(input.formData.get('fileName') ?? blob.name ?? 'media');
  const ext = (rawName.split('.').pop() ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const rule = ALLOWED[ext];
  if (!rule) return fail(400, 'نوع الملف غير مدعوم.');
  if (!blob.size) return fail(400, 'الملف المحدد فارغ أو غير صالح.');
  if (blob.size > rule.max) {
    return fail(413, rule.kind === 'video'
      ? 'الفيديو كبير — أرسل مقطعاً أقصر (الحد الأقصى 10 ميجابايت).'
      : 'حجم الملف يتجاوز الحد الأقصى المسموح به (5 ميجابايت).');
  }

  const caller = await verifyCaller(input.authHeader, env, deps);
  if (!caller) return fail(401, 'يلزم تسجيل الدخول أولاً.');
  if (caller.kind === 'bot-token' && !(caller.tokenRooms ?? []).includes(roomId)) {
    return fail(403, 'لا يُسمح برفع الملفات إلا لأعضاء الغرفة المعتمدين.');
  }
  const store = await resolveChatStore(env, deps);
  if (!store) return fail(503, 'خدمة تخزين الوسائط غير متاحة حالياً.');
  let member = false;
  try {
    member = await isApprovedMemberOrCreator(store, roomId, caller.uid);
  } catch {
    return fail(503, 'تعذر التحقق من العضوية حالياً. يرجى المحاولة مرة أخرى.');
  }
  if (!member) return fail(403, 'لا يُسمح برفع الملفات إلا لأعضاء الغرفة المعتمدين.');

  const rate = await checkUploadRateLimit(env, deps, caller.uid);
  if (!rate.allowed) {
    return {
      status: 429,
      payload: {
        ok: false,
        error: 'رفعت ملفات كثيرة في وقت قصير — انتظر قليلاً ثم حاول مرة أخرى.',
        retryAfterSeconds: rate.retryAfterSeconds,
      },
      retryAfterSeconds: rate.retryAfterSeconds,
    };
  }

  const cfg = supabaseStorageConfig(env);
  if (!cfg) return fail(503, 'خدمة تخزين الوسائط غير مهيأة حالياً.');

  const newPath = () =>
    `${roomId}/${deps.uuid ? deps.uuid() : crypto.randomUUID()}-${sanitizeFileName(rawName, ext)}`;
  let path = newPath();
  // Server-derived from the allowed extension; blob.type (client
  // supplied) is deliberately never read.
  const contentType = rule.contentType;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const bytes = await blob.arrayBuffer();
  let res: Response | null = null;
  // Attempts: one retry for a transient 5xx/network failure, plus
  // one retry under a FRESH object name when storage answers 409
  // (object already exists — x-upsert is false, so a name collision
  // or a half-recorded earlier upload used to surface as a generic
  // 502 and the user's media was lost). A 409 that survives the
  // rename is reported as 409 with an Arabic message the client can
  // show/retry, not masked as a storage outage.
  let conflictRetries = 0;
  for (let attempt = 0; attempt < 3 && !res; attempt++) {
   try {
    const r = await fetchImpl(
      `${cfg.url}/storage/v1/object/${ROOM_MEDIA_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`,
      {
        method: 'POST',
        headers: {
          apikey: cfg.anonKey,
          Authorization: `Bearer ${cfg.anonKey}`,
          'Content-Type': contentType,
          'Cache-Control': 'max-age=31536000',
          'x-upsert': 'false',
        },
        body: bytes,
        signal: AbortSignal.timeout(30_000),
      }
    );
    if (r.status === 409 && conflictRetries < 1) {
      conflictRetries++;
      path = newPath();
      continue;
    }
    if (r.ok || r.status < 500 || attempt === 2) res = r;
   } catch {
    if (attempt === 2) return fail(502, 'خادم التخزين لا يستجيب حالياً — حاول مرة أخرى بعد قليل.');
   }
  }
  if (res && res.status === 409) {
    return fail(409, 'حدث تعارض أثناء رفع الملف — حاول مرة أخرى.');
  }
  if (!res || !res.ok) {
    return fail(502, 'خادم التخزين رفض الملف حالياً — حاول مرة أخرى بعد قليل.');
  }
  return {
    status: 201,
    payload: {
      ok: true,
      path,
      url: `${cfg.url}/storage/v1/object/public/${ROOM_MEDIA_BUCKET}/${path}`,
    },
  };
}
