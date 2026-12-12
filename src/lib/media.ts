import {
  createSupabaseStorageClient,
  DEFAULT_SUPABASE_URL,
  getSupabaseStorageBaseUrl,
  ROOM_MEDIA_BUCKET,
} from './supabase';
import {
  validateVoiceRecording,
  voiceContentType,
  voiceFileExtension,
} from './voice';

export type RoomMediaType = 'image' | 'video' | 'audio';

export const MAX_MEDIA_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_MEDIA_VIDEO_BYTES = 10 * 1024 * 1024;
export const MAX_RAW_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_IMAGE_WIDTH = 1600;
export const DEFAULT_IMAGE_QUALITY = 0.8;
// Slow 2G+VPN links: aim well under the 5MB server cap so one
// upload finishes inside the timeout instead of dying mid-flight.
export const TARGET_IMAGE_BYTES = 1536 * 1024;
export const MAX_MEDIA_URL_LENGTH = 1000;

export const VIDEO_TOO_LARGE_ERROR =
  'الفيديو كبير — أرسل مقطعاً أقصر (الحد الأقصى 10 ميجابايت).';
export const SLOW_VIDEO_UPLOAD_NOTICE =
  'تنبيه: قد يكون رفع الفيديو بطيئاً على اتصال الإنترنت الضعيف.';
export const NON_MEMBER_UPLOAD_ERROR =
  'لا يُسمح برفع الملفات إلا لأعضاء الغرفة المعتمدين.';

const IMAGE_EXTENSION_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const VIDEO_EXTENSION_RE = /\.(mp4|webm|mov|m4v|ogv|3gp)$/i;

export interface MediaUploadMemberContext {
  roomId: string;
  roomCode?: string;
  uid?: string | null;
  isSuspended?: boolean;
  member?: {
    id: string;
    status: string;
    userId?: string;
  } | null;
}

export function assertCanUploadRoomMedia(ctx: MediaUploadMemberContext): void {
  const roomId = ctx.roomId.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(roomId)) {
    throw new Error('معرّف الغرفة غير صالح.');
  }
  if (!ctx.uid || !ctx.uid.trim() || ctx.isSuspended) {
    throw new Error(NON_MEMBER_UPLOAD_ERROR);
  }
  if (!ctx.member || !ctx.member.id || ctx.member.status !== 'approved') {
    throw new Error(NON_MEMBER_UPLOAD_ERROR);
  }
  if (ctx.member.userId && ctx.member.userId !== ctx.uid) {
    throw new Error(NON_MEMBER_UPLOAD_ERROR);
  }
}

export function generateMediaUuid(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.getRandomValues === 'function'
  ) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function sanitizeMediaFileName(
  rawName: string | undefined,
  fallbackExt = 'bin'
): string {
  const base = (rawName ?? '')
    .split(/[\\/]/)
    .pop()
    ?.trim()
    .toLowerCase() ?? '';
  const dotIdx = base.lastIndexOf('.');
  const rawStem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const rawExt = dotIdx > 0 ? base.slice(dotIdx + 1) : '';
  const safeStem =
    rawStem
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'media';
  const safeExt =
    rawExt.replace(/[^a-z0-9]+/g, '').slice(0, 10) ||
    fallbackExt.replace(/[^a-z0-9]+/g, '') ||
    'bin';
  return `${safeStem}.${safeExt}`;
}

export function buildRoomMediaObjectPath(
  roomId: string,
  fileName: string,
  uuid = generateMediaUuid(),
  fallbackExt = 'bin'
): string {
  const validRoomId = roomId.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(validRoomId)) {
    throw new Error('معرّف الغرفة غير صالح.');
  }
  const safeFile = sanitizeMediaFileName(fileName, fallbackExt);
  return `${validRoomId}/${uuid}-${safeFile}`;
}

export function buildAvatarObjectPath(
  uid: string,
  fileName: string,
  uuid = generateMediaUuid(),
  fallbackExt = 'jpg'
): string {
  const validUid = uid.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(validUid)) {
    throw new Error('معرّف المستخدم غير صالح.');
  }
  const safeFile = sanitizeMediaFileName(fileName, fallbackExt);
  return `avatars/${validUid}/${uuid}-${safeFile}`;
}

// SPEC-MEDIAURL-1.0.0 — client mirror of the server guard
// (sanitizeRoomMediaUrl in functions/api/_lib/room-media.ts): a
// room-media URL is valid only on the platform storage origin under
// the public room-media bucket path. The configured base
// (VITE_SUPABASE_URL) and the default project origin are both
// accepted so legitimate media is never hidden when the build env
// and the server env disagree; any foreign host is dropped, so a
// stored foreign URL can never make this browser load media from a
// member's own server.
export function sanitizeRoomMediaUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_MEDIA_URL_LENGTH) return undefined;
  if (/[\s\\\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:') return undefined;
  if (parsed.username || parsed.password) return undefined;
  const allowedOrigins = new Set<string>();
  for (const base of [getSupabaseStorageBaseUrl(), DEFAULT_SUPABASE_URL]) {
    try {
      const baseUrl = new URL(base);
      if (baseUrl.protocol === 'https:') allowedOrigins.add(baseUrl.origin);
    } catch {
      // A malformed configured base simply allows nothing extra.
    }
  }
  if (!allowedOrigins.has(parsed.origin)) return undefined;
  const prefix = `/storage/v1/object/public/${ROOM_MEDIA_BUCKET}/`;
  if (!parsed.pathname.startsWith(prefix)) return undefined;
  const rest = parsed.pathname.slice(prefix.length);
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

// https-only check, kept for upload-return values and avatars: the
// server re-validates room media against the storage bucket at send
// time (SPEC-MEDIAURL-1.0.0), so the upload path must not reject a
// URL the storage proxy legitimately returned.
export function sanitizeHttpsMediaUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_MEDIA_URL_LENGTH) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// File-picker detection only: audio is never attachable as a file —
// voice messages come from the recorder (uploadVoiceRoomMedia).
export function detectMediaKind(file: {
  name?: string;
  type?: string;
}): 'image' | 'video' | null {
  const mime = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  const name = typeof file.name === 'string' ? file.name.trim() : '';
  if (IMAGE_EXTENSION_RE.test(name)) return 'image';
  if (VIDEO_EXTENSION_RE.test(name)) return 'video';
  return null;
}

export function validateMediaAttachmentInput(file: {
  name?: string;
  type?: string;
  size?: number;
}): {
  valid: boolean;
  mediaType?: 'image' | 'video';
  error?: string;
} {
  const mediaType = detectMediaKind(file);
  const size = typeof file.size === 'number' ? file.size : 0;

  if (!mediaType) {
    return {
      valid: false,
      error: 'يرجى اختيار ملف صورة أو فيديو صالح.',
    };
  }
  if (size <= 0) {
    return {
      valid: false,
      error: 'الملف المحدد فارغ أو غير صالح.',
    };
  }
  if (mediaType === 'video' && size > MAX_MEDIA_VIDEO_BYTES) {
    return {
      valid: false,
      mediaType: 'video',
      error: VIDEO_TOO_LARGE_ERROR,
    };
  }
  if (mediaType === 'image' && size > MAX_RAW_IMAGE_BYTES) {
    return {
      valid: false,
      mediaType: 'image',
      error: 'حجم الصورة الأصلي كبير جداً (الحد الأقصى 50 ميجابايت قبل الضغط).',
    };
  }
  return { valid: true, mediaType };
}

export interface CompressImageDeps {
  compressInBrowser?: (input: {
    file: File;
    maxWidth: number;
    quality: number;
  }) => Promise<Blob>;
}

async function defaultCompressImageInBrowser(input: {
  file: File;
  maxWidth: number;
  quality: number;
}): Promise<Blob> {
  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return input.file;
  }

  const objectUrl = URL.createObjectURL(input.file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر قراءة الصورة لضغطها.'));
      el.src = objectUrl;
    });

    const origWidth = img.naturalWidth || img.width || input.maxWidth;
    const origHeight = img.naturalHeight || img.height || input.maxWidth;
    const needsResize = origWidth > input.maxWidth;
    const targetWidth = needsResize ? input.maxWidth : origWidth;
    const targetHeight = Math.max(
      1,
      Math.round((origHeight * targetWidth) / Math.max(1, origWidth))
    );

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return input.file;
    }
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const preferPng = input.file.type === 'image/png' && !needsResize && input.file.size <= MAX_MEDIA_IMAGE_BYTES;
    const outputType = preferPng ? 'image/png' : 'image/jpeg';

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), outputType, input.quality);
    });
    if (!blob) {
      return input.file;
    }

    if (!needsResize && blob.size >= input.file.size && input.file.size <= MAX_MEDIA_IMAGE_BYTES) {
      return input.file;
    }
    return blob;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function compressImageFile(
  file: File,
  options?: {
    maxWidth?: number;
    quality?: number;
    maxBytes?: number;
  },
  deps?: CompressImageDeps
): Promise<{ blob: Blob; contentType: string; fileName: string }> {
  const maxWidth = options?.maxWidth ?? MAX_IMAGE_WIDTH;
  const quality = options?.quality ?? DEFAULT_IMAGE_QUALITY;
  const maxBytes = options?.maxBytes ?? MAX_MEDIA_IMAGE_BYTES;

  // Keep animated GIFs intact when already within size limit
  if (file.type === 'image/gif' && file.size <= maxBytes && !deps?.compressInBrowser) {
    return {
      blob: file,
      contentType: 'image/gif',
      fileName: sanitizeMediaFileName(file.name, 'gif'),
    };
  }

  const compressor = deps?.compressInBrowser ?? defaultCompressImageInBrowser;
  const targetBytes = Math.min(maxBytes, TARGET_IMAGE_BYTES);
  // Already small enough: send as-is, no canvas round-trip that can
  // fail on low-memory phones (broken preview / stuck uploads).
  let resultBlob: Blob = file;
  if (file.size > targetBytes || deps?.compressInBrowser) {
    const attempts: Array<[number, number]> = [
      [maxWidth, quality],
      [1280, 0.72],
      [1024, 0.62],
      [800, 0.55],
    ];
    let best: Blob | null = null;
    for (const [w, q] of attempts) {
      try {
        const blob = await compressor({ file, maxWidth: w, quality: q });
        if (blob.size > 0 && (!best || blob.size < best.size)) best = blob;
        if (blob.size <= targetBytes) break;
      } catch { /* try smaller */ }
    }
    if (best && best.size < file.size) resultBlob = best;
    else if (best && file.size > maxBytes) resultBlob = best;
  }

  if (resultBlob.size > maxBytes) {
    throw new Error(
      'حجم الصورة يتجاوز الحد الأقصى المسموح به (5 ميجابايت) حتى بعد الضغط.'
    );
  }

  const resolvedType =
    resultBlob.type && resultBlob.type.startsWith('image/')
      ? resultBlob.type
      : file.type && file.type.startsWith('image/')
        ? file.type
        : 'image/jpeg';
  const ext =
    resolvedType === 'image/png'
      ? 'png'
      : resolvedType === 'image/webp'
        ? 'webp'
        : resolvedType === 'image/gif'
          ? 'gif'
          : 'jpg';

  const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
  return {
    blob: resultBlob,
    contentType: resolvedType,
    fileName: sanitizeMediaFileName(`${baseName}.${ext}`, ext),
  };
}

export interface VideoThumbnailDeps {
  extractThumbBlob?: (file: File) => Promise<Blob | null>;
}

async function defaultExtractVideoThumbnail(file: File): Promise<Blob | null> {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return null;
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';

  try {
    const loaded = await new Promise<boolean>((resolve) => {
      const timeout = window.setTimeout(() => resolve(false), 6000);
      video.onloadeddata = () => {
        window.clearTimeout(timeout);
        resolve(true);
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        resolve(false);
      };
      video.src = objectUrl;
    });

    if (!loaded || !video.videoWidth || !video.videoHeight) {
      return null;
    }

    const seekTarget =
      Number.isFinite(video.duration) && video.duration > 0.4 ? 0.25 : 0;
    if (seekTarget > 0) {
      await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(() => resolve(), 2500);
        video.onseeked = () => {
          window.clearTimeout(timeout);
          resolve();
        };
        try {
          video.currentTime = seekTarget;
        } catch {
          window.clearTimeout(timeout);
          resolve();
        }
      });
    }

    const maxThumbWidth = 640;
    const width = Math.min(video.videoWidth, maxThumbWidth);
    const height = Math.max(
      1,
      Math.round((video.videoHeight * width) / video.videoWidth)
    );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((res) => resolve(res), 'image/jpeg', 0.75);
    });
    return blob && blob.size > 0 ? blob : null;
  } catch {
    return null;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

export async function extractVideoThumbnail(
  file: File,
  deps?: VideoThumbnailDeps
): Promise<Blob | null> {
  const extractor = deps?.extractThumbBlob ?? defaultExtractVideoThumbnail;
  try {
    return await extractor(file);
  } catch {
    return null;
  }
}

export interface SupabaseObjectUploader {
  (params: {
    bucket: string;
    path: string;
    file: Blob;
    contentType: string;
    onProgress?: (percent: number) => void;
    roomId?: string;
    fileName?: string;
  }): Promise<string>;
}

export const UPLOAD_TIMEOUT_MS = 180_000;
// ~8KB/s floor for 2G+VPN, capped at 10 minutes.
export function uploadTimeoutMs(bytes: number): number {
  return Math.min(600_000, Math.max(UPLOAD_TIMEOUT_MS, Math.ceil(bytes / 8192) * 1000 + 60_000));
}
export function uploadHttpError(status: number, serverError?: string): string {
  if (serverError) return serverError;
  if (status === 401) return 'انتهت جلسة تسجيل الدخول — سجّل الدخول من جديد ثم أعد المحاولة.';
  if (status === 403) return NON_MEMBER_UPLOAD_ERROR;
  if (status === 409) return 'حدث تعارض أثناء رفع الملف — حاول مرة أخرى.';
  if (status === 413) return 'الملف كبير جداً للرفع على هذا الاتصال — اختر ملفاً أصغر.';
  if (status === 429) return 'رفعت ملفات كثيرة في وقت قصير — انتظر قليلاً ثم حاول مرة أخرى.';
  if (status >= 500) return 'خادم التخزين لا يستجيب حالياً — حاول مرة أخرى بعد قليل.';
  return UPLOAD_FAILED_ERROR;
}
export const UPLOAD_NETWORK_ERROR =
  'انقطع الاتصال أثناء الرفع — تحقق من الشبكة أو أوقف VPN ثم أعد المحاولة.';
export const UPLOAD_TIMEOUT_ERROR =
  'انتهت مهلة رفع الملف. تحقق من الاتصال وحاول مرة أخرى.';
export const UPLOAD_FAILED_ERROR =
  'تعذر رفع الملف حالياً. تحقق من الاتصال وحاول مرة أخرى.';

// Same-domain upload proxy: browser -> /api/room-media -> Supabase.
// Direct browser->Supabase uploads stick/fail behind some VPNs while
// the site domain works, so room media never goes direct any more.
async function proxyUploadOnce(params: {
  bucket: string;
  path: string;
  file: Blob;
  contentType: string;
  onProgress?: (percent: number) => void;
  roomId?: string;
  fileName?: string;
}): Promise<string> {
  if (!params.roomId) return defaultSupabaseUploadObject(params);
  const { getIdToken } = await import('../services/apiClient');
  const token = await getIdToken();
  const form = new FormData();
  const fileName = params.fileName ?? params.path.split('/').pop() ?? 'media';
  form.append('roomId', params.roomId);
  form.append('fileName', fileName);
  form.append('file', params.file, fileName);
  return new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/room-media', true);
    xhr.timeout = uploadTimeoutMs(params.file.size);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0 && params.onProgress) {
        // Cap at 99 until the server confirms: 100% must mean done,
        // not merely sent (the stuck-at-100% VPN failure).
        params.onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
      }
    };
    xhr.onload = () => {
      let payload: any = null;
      try { payload = JSON.parse(xhr.responseText); } catch { /* below */ }
      if (xhr.status >= 200 && xhr.status < 300 && payload?.url) {
        params.onProgress?.(100);
        resolve(payload.url);
      } else {
        const err = new Error(uploadHttpError(xhr.status,
          typeof payload?.error === 'string' && payload.error ? payload.error : undefined));
        (err as any).status = xhr.status;
        reject(err);
      }
    };
    xhr.ontimeout = () => reject(new Error(UPLOAD_TIMEOUT_ERROR));
    xhr.onerror = () => reject(new Error(UPLOAD_NETWORK_ERROR));
    xhr.send(form);
  });
}


// Statuses worth one automatic retry: network drop/timeout (no
// status), storage 5xx, and 409 conflict (duplicate object name —
// the server already retries once under a fresh name; a client
// retry is the second line of defence and mints a new server-side
// name). Other 4xx verdicts are never retried.
export function isRetryableUploadStatus(status: unknown): boolean {
  return status === undefined || status === 409 ||
    (typeof status === 'number' && status >= 500);
}

// One automatic retry on transient failures (network drop, timeout,
// storage 5xx, 409 conflict) with a fresh token; never retry other
// 4xx verdicts.
async function defaultProxyUploadObject(params: {
  bucket: string; path: string; file: Blob; contentType: string;
  onProgress?: (percent: number) => void; roomId?: string; fileName?: string;
}): Promise<string> {
  try {
    return await proxyUploadOnce(params);
  } catch (err) {
    const status = (err as any)?.status;
    const transient = isRetryableUploadStatus(status);
    if (!transient || !params.roomId) throw err;
    params.onProgress?.(0);
    await new Promise((r) => setTimeout(r, 1500));
    return proxyUploadOnce(params);
  }
}

async function defaultSupabaseUploadObject(params: {
  bucket: string;
  path: string;
  file: Blob;
  contentType: string;
  onProgress?: (percent: number) => void;
}): Promise<string> {
  const client = createSupabaseStorageClient(params.onProgress);
  const { error } = await client.storage
    .from(params.bucket)
    .upload(params.path, params.file, {
      contentType: params.contentType,
      cacheControl: '31536000',
      upsert: false,
    });

  if (error) {
    const rawMsg = error.message || '';
    // 409 duplicate object name (upsert:false): Arabic, retryable —
    // never surface the raw English storage message.
    if (
      (error as any).statusCode === '409' ||
      (error as any).status === 409 ||
      rawMsg.toLowerCase().includes('already exists') ||
      rawMsg.toLowerCase().includes('duplicate')
    ) {
      throw new Error('حدث تعارض أثناء رفع الملف — حاول مرة أخرى.');
    }
    if (
      rawMsg.toLowerCase().includes('bucket') ||
      rawMsg.toLowerCase().includes('not found')
    ) {
      throw new Error(
        `حاوية التخزين (${params.bucket}) غير موجودة في Supabase Storage. أنشئ حاوية عامة باسم ${params.bucket} أولاً.`
      );
    }
    if (
      rawMsg.toLowerCase().includes('policy') ||
      rawMsg.toLowerCase().includes('row-level security') ||
      rawMsg.toLowerCase().includes('unauthorized')
    ) {
      throw new Error(
        `صلاحيات الرفع في حاوية ${params.bucket} غير مفعلة. تأكد من تفعيل سياسة INSERT للحاوية في Supabase.`
      );
    }
    throw new Error('تعذر رفع الملف إلى Supabase Storage حالياً.');
  }

  const { data } = client.storage.from(params.bucket).getPublicUrl(params.path);
  const safeUrl = sanitizeHttpsMediaUrl(data?.publicUrl);
  if (!safeUrl) {
    throw new Error('تعذر الحصول على رابط HTTPS صالح للملف المرفوع.');
  }
  return safeUrl;
}

export interface UploadRoomMediaDeps
  extends CompressImageDeps,
    VideoThumbnailDeps {
  uploadObject?: SupabaseObjectUploader;
  uuidGenerator?: () => string;
}

export interface UploadedRoomMediaResult {
  mediaType: 'image' | 'video';
  mediaUrl: string;
  mediaThumbUrl?: string;
}

export interface UploadedVoiceMediaResult {
  mediaType: 'audio';
  mediaUrl: string;
  mediaDurationSec: number;
}

// Voice upload: same bucket, same member gate, same object-path shape as
// image/video. The object is named voice.webm / voice.mp4 so it passes
// the Supabase INSERT extension policy (never .m4a).
export async function uploadVoiceRoomMedia(
  input: {
    blob: Blob;
    mimeType?: string;
    durationSec: number;
    memberContext: MediaUploadMemberContext;
    onProgress?: (percent: number) => void;
  },
  deps?: UploadRoomMediaDeps
): Promise<UploadedVoiceMediaResult> {
  assertCanUploadRoomMedia(input.memberContext);
  const validationError = validateVoiceRecording({
    size: input.blob.size,
    durationSec: input.durationSec,
  });
  if (validationError) {
    throw new Error(validationError);
  }
  const mimeType = input.mimeType ?? input.blob.type;
  const ext = voiceFileExtension(mimeType);
  const uploader = deps?.uploadObject ?? defaultProxyUploadObject;
  const genUuid = deps?.uuidGenerator ?? generateMediaUuid;
  const objectPath = buildRoomMediaObjectPath(
    input.memberContext.roomId,
    `voice.${ext}`,
    genUuid(),
    ext
  );
  const mediaUrl = await uploader({
    bucket: ROOM_MEDIA_BUCKET,
    path: objectPath,
    file: input.blob,
    contentType: voiceContentType(mimeType),
    onProgress: input.onProgress,
    roomId: input.memberContext.roomId,
    fileName: `voice.${ext}`,
  });
  const safeMediaUrl = sanitizeHttpsMediaUrl(mediaUrl);
  if (!safeMediaUrl) {
    throw new Error('رابط الرسالة الصوتية المرفوعة غير صالح (يجب أن يبدأ بـ https://).');
  }
  return {
    mediaType: 'audio',
    mediaUrl: safeMediaUrl,
    mediaDurationSec: input.durationSec,
  };
}

export async function uploadRoomMedia(
  input: {
    file: File;
    memberContext: MediaUploadMemberContext;
    onProgress?: (percent: number) => void;
  },
  deps?: UploadRoomMediaDeps
): Promise<UploadedRoomMediaResult> {
  assertCanUploadRoomMedia(input.memberContext);

  const validation = validateMediaAttachmentInput(input.file);
  if (!validation.valid || !validation.mediaType) {
    throw new Error(validation.error ?? 'الملف المرفق غير صالح.');
  }

  const uploader = deps?.uploadObject ?? defaultProxyUploadObject;
  const genUuid = deps?.uuidGenerator ?? generateMediaUuid;

  if (validation.mediaType === 'image') {
    const compressed = await compressImageFile(
      input.file,
      {
        maxWidth: MAX_IMAGE_WIDTH,
        quality: DEFAULT_IMAGE_QUALITY,
        maxBytes: MAX_MEDIA_IMAGE_BYTES,
      },
      deps
    );
    const objectPath = buildRoomMediaObjectPath(
      input.memberContext.roomId,
      compressed.fileName,
      genUuid(),
      'jpg'
    );
    const mediaUrl = await uploader({
      bucket: ROOM_MEDIA_BUCKET,
      path: objectPath,
      file: compressed.blob,
      contentType: compressed.contentType,
      onProgress: input.onProgress,
      roomId: input.memberContext.roomId,
      fileName: compressed.fileName,
    });
    const safeMediaUrl = sanitizeHttpsMediaUrl(mediaUrl);
    if (!safeMediaUrl) {
      throw new Error('رابط الصورة المرفوعة غير صالح (يجب أن يبدأ بـ https://).');
    }
    return {
      mediaType: 'image',
      mediaUrl: safeMediaUrl,
    };
  }

  // Video upload: generate optional thumbnail frame + upload video with progress
  input.onProgress?.(2);
  const thumbBlob = await extractVideoThumbnail(input.file, deps);
  let mediaThumbUrl: string | undefined;
  if (thumbBlob) {
    const thumbPath = buildRoomMediaObjectPath(
      input.memberContext.roomId,
      'thumb.jpg',
      genUuid(),
      'jpg'
    );
    try {
      const uploadedThumb = await uploader({
        bucket: ROOM_MEDIA_BUCKET,
        path: thumbPath,
        file: thumbBlob,
        contentType: 'image/jpeg',
        roomId: input.memberContext.roomId,
        fileName: 'thumb.jpg',
      });
      mediaThumbUrl = sanitizeHttpsMediaUrl(uploadedThumb);
    } catch {
      // Non-fatal: still upload the main video even if thumbnail upload fails.
      mediaThumbUrl = undefined;
    }
  }

  const videoPath = buildRoomMediaObjectPath(
    input.memberContext.roomId,
    input.file.name,
    genUuid(),
    'mp4'
  );
  const videoContentType =
    input.file.type && input.file.type.startsWith('video/')
      ? input.file.type
      : 'video/mp4';

  const mediaUrl = await uploader({
    bucket: ROOM_MEDIA_BUCKET,
    path: videoPath,
    file: input.file,
    contentType: videoContentType,
    onProgress: (pct) => {
      input.onProgress?.(Math.max(5, pct));
    },
    roomId: input.memberContext.roomId,
    fileName: sanitizeMediaFileName(input.file.name, 'mp4'),
  });
  const safeVideoUrl = sanitizeHttpsMediaUrl(mediaUrl);
  if (!safeVideoUrl) {
    throw new Error('رابط الفيديو المرفوع غير صالح (يجب أن يبدأ بـ https://).');
  }

  return {
    mediaType: 'video',
    mediaUrl: safeVideoUrl,
    ...(mediaThumbUrl ? { mediaThumbUrl } : {}),
  };
}

export interface UploadAvatarStorageDeps {
  uploadObject?: SupabaseObjectUploader;
  uuidGenerator?: () => string;
}

export async function uploadAvatarToSupabase(
  uid: string,
  file: File,
  deps?: UploadAvatarStorageDeps
): Promise<string> {
  const safeExt =
    file.type === 'image/png'
      ? 'png'
      : file.type === 'image/webp'
        ? 'webp'
        : file.type === 'image/gif'
          ? 'gif'
          : 'jpg';
  const genUuid = deps?.uuidGenerator ?? generateMediaUuid;
  const objectPath = buildAvatarObjectPath(
    uid,
    file.name || `avatar.${safeExt}`,
    genUuid(),
    safeExt
  );
  const uploader = deps?.uploadObject ?? defaultSupabaseUploadObject;
  const rawUrl = await uploader({
    bucket: ROOM_MEDIA_BUCKET,
    path: objectPath,
    file,
    contentType: file.type || 'image/jpeg',
  });
  const safeUrl = sanitizeHttpsMediaUrl(rawUrl);
  if (!safeUrl) {
    throw new Error('تعذر التحقق من رابط الصورة المرفوعة.');
  }
  return safeUrl;
}
