// Room media upload proxy: browser -> our domain -> Supabase Storage.
// Direct browser->Supabase uploads fail/stick for users whose VPN
// mishandles the storage host, while the site domain works. The anon
// INSERT policy on bucket room-media allows the forward; membership is
// enforced here before any byte reaches storage.
import { isApprovedMemberOrCreator } from './membership.ts';
import {
  resolveChatStore,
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

// Extensions the bucket INSERT policy accepts.
const ALLOWED: Record<string, { kind: 'image' | 'video' | 'audio'; max: number }> = {
  png: { kind: 'image', max: MAX_IMAGE_BYTES },
  jpg: { kind: 'image', max: MAX_IMAGE_BYTES },
  jpeg: { kind: 'image', max: MAX_IMAGE_BYTES },
  webp: { kind: 'image', max: MAX_IMAGE_BYTES },
  gif: { kind: 'image', max: MAX_IMAGE_BYTES },
  mp4: { kind: 'video', max: MAX_VIDEO_BYTES },
  webm: { kind: 'video', max: MAX_VIDEO_BYTES },
  mov: { kind: 'video', max: MAX_VIDEO_BYTES },
  mp3: { kind: 'audio', max: MAX_AUDIO_BYTES },
  ogg: { kind: 'audio', max: MAX_AUDIO_BYTES },
  wav: { kind: 'audio', max: MAX_AUDIO_BYTES },
};

export interface RoomMediaDeps extends GuardDeps {
  fetchImpl?: typeof fetch;
  uuid?: () => string;
}

function fail(status: number, error: string) {
  return { status, payload: { ok: false, error } };
}

export function supabaseStorageConfig(env: any): { url: string; anonKey: string } | null {
  const url = String(env?.SUPABASE_URL || env?.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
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

function sanitizeFileName(raw: string, ext: string): string {
  const stem = raw.replace(/\.[^.]*$/, '').toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'media';
  return `${stem}.${ext}`;
}

export async function handleRoomMediaUpload(
  env: any,
  input: { authHeader: string | null | undefined; formData: FormData },
  deps: RoomMediaDeps = {}
): Promise<{ status: number; payload: Record<string, unknown> }> {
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

  const cfg = supabaseStorageConfig(env);
  if (!cfg) return fail(503, 'خدمة تخزين الوسائط غير مهيأة حالياً.');

  const uuid = deps.uuid ? deps.uuid() : crypto.randomUUID();
  const path = `${roomId}/${uuid}-${sanitizeFileName(rawName, ext)}`;
  const contentType = blob.type && blob.type.includes('/') ? blob.type : 'application/octet-stream';
  const fetchImpl = deps.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(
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
        body: await blob.arrayBuffer(),
      }
    );
  } catch {
    return fail(502, 'تعذر رفع الملف حالياً. تحقق من الاتصال وحاول مرة أخرى.');
  }
  if (!res.ok) {
    return fail(502, 'تعذر رفع الملف حالياً. يرجى المحاولة مرة أخرى.');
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
