// SPEC-CHATAPI-1.0.0 §9 F2 — GET /api/room-messages core: verify the
// caller (bot token or Firebase ID token, Q1), enforce live membership
// (Q8: members only — a room code alone never grants API reads), serve
// the KV fast path (room-latest:{roomId}) when nothing is new, and fall
// back to a direct Firestore read when the pointer is absent (§9 F2).
// SPEC-WRITEAPI-1.0.0 — POST/PATCH/DELETE on the same route: send, edit
// and delete messages as the token owner, with the server enforcing
// the firestore.rules invariants in code (service-account REST writes
// bypass the rules, so a missing invariant is a bug, not a shortcut).
import {
  type FirestoreDoc,
} from './firestore-rest.ts';
// SPEC-D1-1.0.0 §6 — all chat data goes through the ChatStore seam
// (D1 in production, the Firestore reference store in contract tests).
import { asStore, isStoreError, type ChatStore } from './chat-store.ts';
import {
  afterMessageWritten,
} from './after-message-written.ts';
import {
  type FanOutResult,
} from './webhook-fanout.ts';
import {
  checkCoarseRateLimit,
  getDailyMessageLimitConfig,
  resolveRoomDailyBudget,
  isChatApiFlagEnabled,
  resolveChatStore,
  sha256Hex,
  verifyCaller,
  type CallerIdentity,
  type GuardDeps,
} from './notify-guard.ts';
import { checkMembershipWithLeg } from './membership.ts';
import { validMediaDurationSec } from './message-display.ts';
import { resolveKv } from './kv-d1.ts';
import { sanitizeRoomMediaUrl } from './room-media.ts';
import { AGENT_WEB_SEND_DENIED, maySendFromWeb } from './account-kind.ts';

// VIP auto-expiry (0014): VIP lasts 60 minutes from enabling, then
// the room is effectively normal again (badge gone, all may speak)
// until the creator re-enables it. vipUntil null = legacy VIP with
// no expiry stored (pre-0014 rows get one from the migration).
export const VIP_DURATION_MS = 60 * 60 * 1000;
export function vipUntilMs(roomData: Record<string, unknown>): number | null {
  const v = roomData.vipUntil;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isNaN(t) ? null : t; }
  return null;
}
export function isVipActive(roomData: Record<string, unknown>, nowMs: number): boolean {
  if (roomData.chatMode !== 'vip') return false;
  const until = vipUntilMs(roomData);
  // Null expiry = no live VIP window (legacy rows were given one
  // by migration 0014); treating it as permanent resurrected VIP
  // forever after a speaker-only patch cleared vipUntil.
  return until !== null && until > nowMs;
}

export interface RoomMessagesPageParams {
  roomId: string;
  after?: string;
  limit?: number;
  latest?: boolean;
  // Member-messages panel: only this sender's messages, newest first.
  // Membership is checked exactly as for the plain read first.
  senderUid?: string;
}

export interface RoomMessagesPageResult {
  status: number;
  payload: Record<string, unknown>;
  retryAfterSeconds?: number;
}

export interface RoomMessagesDeps extends GuardDeps {
  kv?: any;
  // Webhook delivery (fan-out after a send). Separate from the
  // Firestore REST fetch, same split as webhook-fanout.ts.
  deliverFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function publicMessage(
  env: any,
  doc: { id: string; data: Record<string, unknown> }
) {
  const d = doc.data;
  // SPEC-MEDIAURL-1.0.0 read guard: media stored before the write
  // guard (or written around it) only surfaces when it points at the
  // platform storage bucket — a foreign URL is dropped, text stays.
  const safeMediaUrl =
    typeof d.mediaType === 'string'
      ? sanitizeRoomMediaUrl(env, d.mediaUrl)
      : undefined;
  const safeThumbUrl = safeMediaUrl
    ? sanitizeRoomMediaUrl(env, d.mediaThumbUrl)
    : undefined;
  const mentions = Array.isArray(d.mentions)
    ? (d.mentions as unknown[]).filter((m): m is string => typeof m === 'string')
    : [];
  return {
    id: doc.id,
    senderName: typeof d.senderName === 'string' ? d.senderName : '',
    // SPEC-D1 S10 (deviation D-S10-4, additive): the client renders
    // the sender's avatar and its own-message state from memberId /
    // senderUid / sender avatar — the store already carries them, the
    // API used to drop them. Existing fields are untouched, so agents
    // reading the published shape are unaffected.
    ...(typeof d.memberId === 'string' ? { memberId: d.memberId } : {}),
    ...(typeof d.senderUid === 'string' ? { senderUid: d.senderUid } : {}),
    ...(typeof d.senderAvatarType === 'string'
      ? { senderAvatarType: d.senderAvatarType }
      : {}),
    ...(typeof d.senderAvatarIcon === 'string'
      ? { senderAvatarIcon: d.senderAvatarIcon }
      : {}),
    ...(typeof d.senderAvatarUrl === 'string'
      ? { senderAvatarUrl: d.senderAvatarUrl }
      : {}),
    text: typeof d.text === 'string' ? d.text : '',
    ts: d.ts instanceof Date ? d.ts.toISOString() : null,
    ...(d.edited === true ? { edited: true } : {}),
    ...(typeof d.replyToMessageId === 'string'
      ? { replyToMessageId: d.replyToMessageId }
      : {}),
    mentions,
    ...(safeMediaUrl
      ? {
          media: {
            mediaType: d.mediaType as string,
            mediaUrl: safeMediaUrl,
            ...(safeThumbUrl ? { mediaThumbUrl: safeThumbUrl } : {}),
            ...(validMediaDurationSec(d.mediaDurationSec) !== undefined
              ? { mediaDurationSec: validMediaDurationSec(d.mediaDurationSec) }
              : {}),
          },
        }
      : {}),
    // SPEC-WRITEAPI §5.4 — provenance, only when the stored doc
    // carries it. Existing consumers ignore the field.
    ...(d.viaApi === true ? { viaApi: true as const } : {}),
  };
}

export async function fetchRoomMessagesPage(
  env: any,
  params: RoomMessagesPageParams,
  authHeader: string | null | undefined,
  deps: RoomMessagesDeps = {}
): Promise<RoomMessagesPageResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return {
      status: 503,
      payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' },
    };
  }
  try {
    if (!(await isChatApiFlagEnabled(store, 'readApiEnabled'))) {
      return {
        status: 503,
        payload: { ok: false, error: 'واجهة القراءة متوقفة حالياً.' },
      };
    }

    const roomId = (params.roomId ?? '').trim();
    if (!ID_PATTERN.test(roomId)) {
      return { status: 400, payload: { ok: false, error: 'معرّف الغرفة غير صالح.' } };
    }
    const senderUid = params.senderUid ? params.senderUid.trim() : undefined;
    if (senderUid !== undefined && !ID_PATTERN.test(senderUid)) {
      return { status: 400, payload: { ok: false, error: 'معرّف العضو غير صالح.' } };
    }
    const after = params.after ? params.after.trim() : undefined;
    if (after !== undefined && !ID_PATTERN.test(after)) {
      return { status: 400, payload: { ok: false, error: 'مؤشر الترقيم غير صالح.' } };
    }
    const limitRaw = params.limit ?? 50;
    const limit = Number.isFinite(limitRaw)
      ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
      : 50;

    const caller = await verifyCaller(authHeader, env, deps);
    if (!caller) {
      return { status: 401, payload: { ok: false, error: 'يلزم رمز صالح للقراءة.' } };
    }

    // SPEC §3.3 — rate limit, burst 2 per 2s window: one poll tick
    // may read twice back-to-back (cursor poll + recovery refetch).
    const kv = deps.kv ?? resolveKv(env);
    if (kv) {
      const rateKey = `lastpoll:${await sha256Hex(
        caller.kind === 'bot-token'
          ? `bot:${caller.tokenId ?? caller.uid}`
          : `uid:${caller.uid}`
      )}`;
      const rate = await checkCoarseRateLimit(kv, rateKey, nowMs, { burst: 2 });
      if (!rate.allowed) {
        return {
          status: 429,
          payload: { ok: false, error: 'فحص سريع جداً — انتظر قليلاً ثم أعد المحاولة.' },
          retryAfterSeconds: rate.retryAfterSeconds,
        };
      }
    }

    const room = await store.getRoom(roomId);
    if (!room) {
      return { status: 404, payload: { ok: false, error: 'الغرفة غير موجودة.' } };
    }
    const roomName = typeof room.data.name === 'string' ? room.data.name : roomId;

    if (caller.kind === 'bot-token' && !(caller.tokenRooms ?? []).includes(roomId)) {
      return {
        status: 403,
        payload: { ok: false, error: 'هذه الغرفة خارج نطاق الرمز.' },
      };
    }
    // SPEC-FIX2: the room doc is already fetched above — pass it in so
    // the creator check needs no second read.
    const membership = await checkMembershipWithLeg(store, roomId, caller.uid, room);
    if (!membership.ok) {
      return {
        status: 403,
        payload: { ok: false, error: 'لست عضواً معتمداً في هذه الغرفة.' },
      };
    }

    // Fast path (SPEC §9 F2): the KV pointer says the newest message is
    // exactly the one the caller already has — answer empty with no
    // Firestore read at all.
    if (!senderUid && after && kv && typeof kv.get === 'function') {
      try {
        const raw = await kv.get(`room-latest:${roomId}`);
        if (raw) {
          const pointer = JSON.parse(raw) as { messageId?: unknown };
          if (pointer.messageId === after) {
            return {
              status: 200,
              payload: {
                ok: true,
                roomId,
                roomName,
                messages: [],
                hasMore: false,
                nextCursor: after,
              },
            };
          }
        }
      } catch {
        // A broken pointer never blocks the read — fall through to Firestore.
      }
    }

    // The `after` cursor must exist (400 otherwise).
    if (after) {
      const afterDoc = await store.getMessage(roomId, after);
      if (!afterDoc) {
        return { status: 400, payload: { ok: false, error: 'مؤشر الترقيم غير موجود.' } };
      }
    }

    // SPEC-D1 §6.2 — the indexed cursor query on idx_messages_room_ts
    // (D1) / the ListAll + in-memory sort/page (Firestore reference
    // store, verbatim SPEC-FIX5 H3 behaviour). The orderBy-ts contract
    // is preserved by both: a doc missing `ts` has no position in the
    // ts order and is excluded; sort is ts ASC, tiebreak id ASC.
    let page: { id: string; data: Record<string, unknown> }[];
    let hasMore: boolean;
    if (senderUid) {
      if (store.listMessagesBySender) {
        ({ docs: page, hasMore } = await store.listMessagesBySender(roomId, senderUid, limit));
      } else {
        const matches: typeof page = [];
        let cursor: string | null = null;
        for (;;) {
          const chunk = await store.listMessagesAfter(roomId, cursor, 100);
          for (const doc of chunk.docs) {
            if (doc.data.senderUid === senderUid) matches.push(doc);
          }
          if (!chunk.hasMore || chunk.docs.length === 0) break;
          cursor = chunk.docs[chunk.docs.length - 1]?.id ?? null;
          if (!cursor) break;
        }
        hasMore = matches.length > limit;
        page = matches.slice(-limit).reverse();
      }
    } else if (params.latest && !after && store.listLatestMessages) {
      ({ docs: page, hasMore } = await store.listLatestMessages(roomId, limit));
    } else {
      ({ docs: page, hasMore } = await store.listMessagesAfter(roomId, after ?? null, limit));
    }

    // SPEC §9 F1 — lastUsedAt is touched at most once an hour (no write
    // per poll; KV/Firestore quotas).
    if (
      caller.kind === 'bot-token' &&
      caller.tokenHash &&
      (caller.tokenLastUsedAt === null ||
        caller.tokenLastUsedAt === undefined ||
        nowMs - caller.tokenLastUsedAt.getTime() >= 60 * 60 * 1000)
    ) {
      try {
        await store.touchBotTokenLastUsed(caller.tokenHash, new Date(nowMs));
      } catch {
        // Never fail a read over a bookkeeping write.
      }
    }

    return {
      status: 200,
      payload: {
        ok: true,
        roomId,
        roomName,
        messages: page.map((doc) => publicMessage(env, doc)),
        hasMore,
        nextCursor: senderUid
          ? null
          : page.length > 0
            ? page[page.length - 1]?.id ?? after ?? null
            : (after ?? null),
      },
    };
  } catch (e) {
    // SPEC-FIX4 defect 6 / SPEC-D1 D19 — a failed backend read is a
    // 500, never a silent empty list / wrong 404 / wrong 403. Only
    // the backend failure is caught; anything else keeps propagating.
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر قراءة الرسائل حالياً.' },
      };
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// SPEC-WRITEAPI-1.0.0 — POST / PATCH / DELETE /api/room-messages.
// ---------------------------------------------------------------------------

export interface WriteMessageBody {
  roomId?: unknown;
  messageId?: unknown;
  text?: unknown;
  mentions?: unknown;
  replyToMessageId?: unknown;
  mediaType?: unknown;
  mediaUrl?: unknown;
  mediaThumbUrl?: unknown;
  mediaDurationSec?: unknown;
}

const WRITE_API_401 = 'يلزم رمز صالح للكتابة.';
const WRITE_API_503_FLAG = 'واجهة الكتابة متوقفة حالياً.';
// SPEC-LAUNCH-ITEM2 §4 شريحة 3 — حدّ الاندفاع: رسائل/دقيقة/مستخدم/غرفة.
export const MESSAGE_BURST_PER_MINUTE = 20;
// Daily send cap: ONE global limit for every sender (default
// 1000/day), set by the developer in the dashboard with an exempt
// account list — see getDailyMessageLimitConfig in notify-guard.ts.
// Counting stays per bot token / per web user. The 2 s interval
// and the 20/minute burst above apply to everyone, exempt included.

// Server-generated 20-character id from the Firestore auto-ID alphabet
// (A-Za-z0-9), crypto.getRandomValues — the same shape the client SDK
// produces. Uniqueness is by construction; a collision (create
// returning non-200) is answered 503 and the caller retries (§6.4).
const AUTO_ID_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function generateMessageId(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  let id = '';
  for (const b of bytes) id += AUTO_ID_ALPHABET[b % AUTO_ID_ALPHABET.length];
  return id;
}

// --- Mentions (server-side mirror of src/services/mentions.ts) -----------

// The client's token rule, copied verbatim (MENTION_TOKEN_PATTERN):
// a @-token is 2–32 letters/marks/numbers/underscore/dot/dash,
// preceded by start-of-text or a separator.
const MENTION_TOKEN_PATTERN =
  /(?:^|[\s.,;:!?()\[\]«»"'“”‘’،؛؟])@([\p{L}\p{M}\p{N}_.\-]{2,32})/gu;

export function extractMentionTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of text.matchAll(MENTION_TOKEN_PATTERN)) {
    const token = match[1] ?? '';
    const key = token.toLowerCase();
    if (token && !seen.has(key)) {
      seen.add(key);
      out.push(token);
    }
  }
  return out;
}

export interface MentionMember {
  userId?: string;
  name: string;
  status: string;
}

function mentionMembersOf(
  docs: FirestoreDoc[]
): MentionMember[] {
  return docs.map((d) => ({
    userId: typeof d.data.userId === 'string' ? d.data.userId : undefined,
    name: typeof d.data.name === 'string' ? d.data.name : '',
    status: typeof d.data.status === 'string' ? d.data.status : '',
  }));
}

// Full room resolution (async), mirroring resolveRoomMentions exactly:
// @username via the public claim doc usernames/{sha256Hex(lowercased)}
// — only when that uid is an approved member of THIS room — else
// display-name / first-word fallback from the member list. Approved
// members only, never the sender, max 10, order preserved, unknown
// tokens stay plain text. A claim lookup that fails falls back to the
// display-name branch, exactly like the client's readUsernameUid catch.
export async function resolveRoomMentionsServer(
  storeOrRest: ChatStore | import('./firestore-rest.ts').FirestoreRestDeps,
  text: string,
  selfUid: string,
  members: MentionMember[]
): Promise<string[]> {
  const store = asStore(storeOrRest);
  const tokens = extractMentionTokens(text);
  const approved = members.filter((m) => m.status === 'approved');
  const out: string[] = [];
  for (const token of tokens) {
    const key = token.toLowerCase();
    let uid: string | null = null;
    try {
      const claim = await store.getUsernameClaim(await sha256Hex(key));
      const claimed =
        claim && typeof claim.data.uid === 'string' ? claim.data.uid : null;
      if (
        claimed &&
        claimed !== selfUid &&
        approved.some((m) => m.userId === claimed)
      ) {
        uid = claimed;
      }
    } catch {
      uid = null;
    }
    if (!uid) {
      const byName =
        approved.find(
          (m) =>
            m.userId &&
            m.userId !== selfUid &&
            m.name.trim().toLowerCase() === key
        ) ??
        approved.find(
          (m) =>
            m.userId &&
            m.userId !== selfUid &&
            (m.name.trim().toLowerCase().split(/\s+/)[0] ?? '') === key &&
            m.name.trim().toLowerCase() !== key
        );
      if (byName?.userId) uid = byName.userId;
    }
    if (uid && !out.includes(uid)) {
      out.push(uid);
      if (out.length >= 10) break;
    }
  }
  return out;
}

// Explicit mentions: the array wins over @-resolution (client parity).
// Each entry must be a valid id, an approved member of THIS room, and
// never the sender — otherwise null (the caller answers 400).
// Deduplicated, max 10 (checked on the raw array, like the client).
async function validateExplicitMentions(
  storeOrRest: ChatStore | import('./firestore-rest.ts').FirestoreRestDeps,
  roomId: string,
  raw: unknown,
  selfUid: string
): Promise<string[] | null> {
  const store = asStore(storeOrRest);
  if (!Array.isArray(raw)) return null;
  if (raw.length > 10) return null;
  for (const m of raw) {
    if (typeof m !== 'string' || !ID_PATTERN.test(m) || m === selfUid) {
      return null;
    }
  }
  const deduped = [...new Set(raw as string[])];
  const members = await store.listRoomMembers(roomId);
  const approved = new Set(
    mentionMembersOf(members)
      .filter((m) => m.status === 'approved' && m.userId)
      .map((m) => m.userId as string)
  );
  if (deduped.some((uid) => !approved.has(uid))) return null;
  return deduped;
}

// --- Sender member resolution (§6.1) --------------------------------------

export interface SenderMember {
  memberId: string;
  memberName: string;
  // Avatar fields copied verbatim from the member doc when present
  // (the server never accepts avatar fields from the request body).
  avatar?: {
    senderAvatarType?: string;
    senderAvatarIcon?: string;
    senderAvatarUrl?: string;
  };
}

// Walk the same three legs as checkMembershipWithLeg (pointer →
// creator/userId list) and return the member doc's id + name, or null
// when the caller has no member doc at all (the defect-3 shape: a
// creator with NO member doc cannot have a server-written message that
// satisfies the rules' shape — the endpoint answers 403, it never
// fabricates a member doc or a dangling memberId). The user profile is
// reused where the caller already has it.
//
// FIX1 B2: the pointer leg is STRICTER than checkMembershipWithLeg's
// read-path tolerance — it accepts the doc ONLY when
// member.data.userId === uid. The rules' create invariant
// (firestore.rules:813-815, verified against the live rules) requires
// the member doc to carry 'userId' AND userId == request.auth.uid AND
// name == incoming().senderName; a userId-less (unclaimed legacy) doc
// or a doc owned by another uid falls through to the list leg, which
// can only match the caller's own uid. The READ path's tolerance in
// checkMembershipWithLeg is untouched (out of scope for this cycle).
export async function resolveSenderMember(
  storeOrRest: ChatStore | import('./firestore-rest.ts').FirestoreRestDeps,
  roomId: string,
  uid: string,
  profileDoc?: FirestoreDoc | null
): Promise<SenderMember | null> {
  const store = asStore(storeOrRest);
  const entry = await store.getUserRoomEntry(uid, roomId);
  const memberId =
    entry && typeof entry.data.memberId === 'string' ? entry.data.memberId : null;
  let member: FirestoreDoc | null = null;
  if (memberId) {
    const doc = await store.getRoomMember(roomId, memberId);
    if (doc && doc.data.status === 'approved') {
      // FIX1 B2: userId-less docs and other-uid docs are rejected here
      // (the pointer is owner-writable, so it proves nothing by
      // itself); the list leg below can only match the caller's own uid.
      if (doc.data.userId === uid) member = doc;
    }
  }
  if (!member) {
    member = await store.findRoomMemberByUser(roomId, uid);
  }
  if (!member) return null;
  let name =
    typeof member.data.name === 'string' && member.data.name.trim()
      ? (member.data.name as string)
      : '';
  if (!name) {
    // Fallback to the owner's profile name; a body senderName is never
    // used. The profile is fetched only when the member doc has no
    // usable name (it is normally already fetched by the caller).
    const profile = profileDoc ?? (await store.getUser(uid));
    const username =
      profile && typeof profile.data.username === 'string'
        ? (profile.data.username as string)
        : '';
    const display =
      profile && typeof profile.data.displayName === 'string'
        ? (profile.data.displayName as string)
        : '';
    name = (username || display).trim();
  }
  if (!name) return null;
  // FIX1 B3: member docs carry avatarType / avatarIcon / avatarUrl
  // (RoomMemberRecord, src/services/rooms.ts:145-147; the rules'
  // member hasOnly list, firestore.rules:172 — no senderAvatar*
  // fields). senderAvatarType / senderAvatarIcon / senderAvatarUrl
  // exist only on MESSAGE docs. The copy below reads the real
  // member-doc fields and writes the senderAvatar* fields on the
  // message doc — the same mapping the client does in
  // sendRoomMessage (rooms.ts:3295-3303, via normalizeAvatarIdentity;
  // RoomPage.tsx:1648-1652 feeds it the member's identity). Member
  // docs are written normalized by the join flow (rooms.ts:638-652:
  // avatarType 'icon'|'image', valid preset icon id, https avatarUrl),
  // so the verbatim copy equals the client's normalized values.
  const avatar: SenderMember['avatar'] = {};
  if (typeof member.data.avatarType === 'string') {
    avatar.senderAvatarType = member.data.avatarType;
  }
  if (typeof member.data.avatarIcon === 'string') {
    avatar.senderAvatarIcon = member.data.avatarIcon;
  }
  if (typeof member.data.avatarUrl === 'string') {
    avatar.senderAvatarUrl = member.data.avatarUrl;
  }
  return {
    memberId: member.id,
    memberName: name,
    ...(Object.keys(avatar).length > 0 ? { avatar } : {}),
  };
}

// --- Rate limits (§9) -------------------------------------------------------

// The team's day, not UTC (Asia/Damascus).
function damascusParts(nowMs: number) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Damascus',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(nowMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    second: Number(get('second')),
  };
}

export function damascusDayString(nowMs: number): string {
  const p = damascusParts(nowMs);
  return `${p.year}-${p.month}-${p.day}`;
}

function secondsUntilDamascusMidnight(nowMs: number): number {
  const p = damascusParts(nowMs);
  return 24 * 3600 - (p.hour * 3600 + p.minute * 60 + p.second);
}

// SPEC §9 F1 — lastUsedAt is touched at most once an hour (bot-token
// callers only), and never fails the operation.
async function touchLastUsedAt(
  store: ChatStore,
  caller: CallerIdentity,
  nowMs: number
): Promise<void> {
  if (
    caller.kind !== 'bot-token' ||
    !caller.tokenHash ||
    (caller.tokenLastUsedAt !== null &&
      caller.tokenLastUsedAt !== undefined &&
      nowMs - caller.tokenLastUsedAt.getTime() < 60 * 60 * 1000)
  ) {
    return;
  }
  try {
    await store.touchBotTokenLastUsed(caller.tokenHash, new Date(nowMs));
  } catch {
    // Never fail a write over a bookkeeping write.
  }
}

// --- Shared write preamble (order mirrors the read path) --------------------

interface WriteOpContext {
  store: ChatStore;
  kv: any;
  caller: CallerIdentity;
  roomId: string;
  room: FirestoreDoc;
  roomName: string;
  profile: FirestoreDoc | null;
  nowMs: number;
  // Daily-cap bookkeeping (send only, kv present): the key and the
  // count read before the create, so the increment lands after a
  // successful create only.
  dailyCounters?: Array<{ key: string; count: number }>;
}

type BeginWriteResult =
  | { ok: true; ctx: WriteOpContext }
  | { ok: false; result: RoomMessagesPageResult };

function writeError(
  status: number,
  error: string,
  retryAfterSeconds?: number
): RoomMessagesPageResult {
  return { status, payload: { ok: false, error }, retryAfterSeconds };
}

// Precedence (§5.5 + task order): resolveChatStore (503) →
// writeApiEnabled flag (503) → id formats (400) → verifyCaller (401) →
// coarse interval rate limit (429) → room getDoc (404) → daily cap
// (429) → token scope (403) → membership (403) → suspension (403).
// FIX1 M2: the daily cap moved after the room getDoc — a capped token
// asking for a nonexistent room gets 404, not 429. The 2 s interval
// check stays where it is (it mirrors the read path).
// A KV failure inside the rate-limit step fails OPEN per
// SPEC-ROOMMSGS-1.0.0 §3.1 (the send proceeds) — never 429, never 503.
async function beginWriteOp(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomMessagesDeps,
  opts: { dailyCap: boolean; messageIdRaw?: string; op?: 'send' | 'edit' | 'delete' }
): Promise<BeginWriteResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return {
      ok: false,
      result: writeError(503, 'الخدمة غير مهيأة حالياً.'),
    };
  }
  if (!(await isChatApiFlagEnabled(store, 'writeApiEnabled'))) {
    return { ok: false, result: writeError(503, WRITE_API_503_FLAG) };
  }
  const roomId = (roomIdRaw ?? '').trim();
  if (!ID_PATTERN.test(roomId)) {
    return {
      ok: false,
      result: writeError(400, 'معرّف الغرفة أو الرسالة غير صالح.'),
    };
  }
  const messageId =
    opts.messageIdRaw !== undefined ? (opts.messageIdRaw ?? '').trim() : undefined;
  if (messageId !== undefined && !ID_PATTERN.test(messageId)) {
    return {
      ok: false,
      result: writeError(400, 'معرّف الغرفة أو الرسالة غير صالح.'),
    };
  }
  const caller = await verifyCaller(authHeader, env, deps);
  if (!caller) {
    return { ok: false, result: writeError(401, WRITE_API_401) };
  }
  const kv = deps.kv ?? resolveKv(env);
  // No KV bound: the rate limits cannot run — same rule as the read
  // path, which skips its coarse limit when kv is absent. In
  // production VISITS_KV is always bound.
  // FIX1 M2: only the 2 s interval check runs here (it mirrors the
  // read path). The daily-cap check runs AFTER the room getDoc below,
  // so a capped token asking for a nonexistent room gets 404, not 429.
  let dailyCounters: Array<{ key: string; count: number }> = [];
  if (kv) {
    const intervalKey = `lastsend:${await sha256Hex(
      caller.kind === 'bot-token'
        ? `bot:${caller.tokenId ?? caller.uid}:${roomId}`
        : `uid:${caller.uid}:${roomId}`
    )}`;
    const rate = await checkCoarseRateLimit(kv, intervalKey, nowMs);
    if (!rate.allowed) {
      return {
        ok: false,
        result: writeError(
          429,
          'إرسال سريع جداً — انتظر قليلاً ثم أعد المحاولة.',
          rate.retryAfterSeconds === 0 ? 5 : rate.retryAfterSeconds
        ),
      };
    }
  }
  const room = await store.getRoom(roomId);
  if (!room) {
    return { ok: false, result: writeError(404, 'الغرفة غير موجودة.') };
  }
  const roomName = typeof room.data.name === 'string' ? room.data.name : roomId;
  if (kv && opts.dailyCap) {
    // Room budget (Ali): developer sets room daily budget (default
    // 2000); creator distributes per-member limits + exempt members.
    // Developer-exempt accounts bypass both. Room-exempt members
    // bypass their member limit but still count toward room budget.
    const limitConfig = await getDailyMessageLimitConfig(store);
    if (!limitConfig.exemptUids.includes(caller.uid)) {
      const day = damascusDayString(nowMs);
      const roomKey = `writes:room:${roomId}:${day}`;
      const readCount = async (key: string) => {
        try { const raw = await kv.get(key); return raw ? Number(raw) || 0 : 0; }
        catch { return 0; }
      };
      const roomBudget = resolveRoomDailyBudget(room.data, limitConfig.limit);
      const roomCount = await readCount(roomKey);
      if (roomCount >= roomBudget) {
        return { ok: false, result: writeError(429,
          `بلغت الغرفة ميزانيتها اليومية (${roomBudget} رسالة). حاول غداً.`,
          secondsUntilDamascusMidnight(nowMs)) };
      }
      dailyCounters.push({ key: roomKey, count: roomCount });
      const exemptMembers = Array.isArray(room.data.memberLimitExemptUids) ? room.data.memberLimitExemptUids : [];
      const limits = room.data.memberMessageLimits && typeof room.data.memberMessageLimits === 'object'
        ? room.data.memberMessageLimits as Record<string, unknown> : {};
      const memberLimit = limits[caller.uid];
      if (!exemptMembers.includes(caller.uid) &&
          typeof memberLimit === 'number' && Number.isInteger(memberLimit) && memberLimit >= 0) {
        const memberKey = `writes:room:${roomId}:uid:${caller.uid}:${day}`;
        const memberCount = await readCount(memberKey);
        if (memberCount >= memberLimit) {
          return { ok: false, result: writeError(429,
            `وصلت إلى حدك اليومي في هذه الغرفة (${memberLimit} رسالة). حاول غداً.`,
            secondsUntilDamascusMidnight(nowMs)) };
        }
        dailyCounters.push({ key: memberKey, count: memberCount });
      }
    }
  }
  // SPEC-LAUNCH-ITEM2 §4 شريحة 3 — حدّ الاندفاع: 20 رسالة في الدقيقة
  // لكل مستخدم في كل غرفة (KV). يعمل في مسار الإرسال فقط (dailyCap)،
  // وبعد الحد اليومي — فعند بلوغ الحدين معاً يفوز الحد اليومي
  // برسالة أدق. الفاصل (٢ ث) والحد اليومي يبقيان كما هما؛
  // الاندفاع يكبح الإزعاج المستمر (٢٠/دقيقة < ٣٠/دقيقة التي
  // يسمح بها الفاصل وحده).
  // SPEC-ROOMMSGS-1.0.0 §3.1 — FAIL-OPEN: a KV failure in the burst
  // get/put must not 429 the send; the send proceeds (the limiter is
  // a soft guard, KV failing must never brick sends).
  if (kv && opts.dailyCap) {
    const minute = Math.floor(nowMs / 60000);
    const burstKey = `sendburst:${await sha256Hex(
      caller.kind === 'bot-token'
        ? `bot:${caller.tokenId ?? caller.uid}:${roomId}`
        : `uid:${caller.uid}:${roomId}`
    )}:${minute}`;
    let burstCount: number;
    try {
      const raw = await kv.get(burstKey);
      burstCount = raw ? Number(raw) || 0 : 0;
    } catch {
      // Fail open — count unknown, send proceeds.
      burstCount = 0;
    }
    if (burstCount >= MESSAGE_BURST_PER_MINUTE) {
      return {
        ok: false,
        result: writeError(
          429,
          'أرسلت رسائل كثيرة خلال دقيقة — انتظر قليلاً ثم أعد المحاولة.',
          Math.max(1, Math.ceil(((minute + 1) * 60000 - nowMs) / 1000))
        ),
      };
    }
    try {
      await kv.put(burstKey, String(burstCount + 1), {
        expirationTtl: 120,
      });
    } catch {
      // SPEC-ROOMMSGS-1.0.0 §3.1 — fail open: a failed burst write
      // must not 429 a send that already passed the limits.
    }
  }
  if (caller.kind === 'bot-token' && !(caller.tokenRooms ?? []).includes(roomId)) {
    return {
      ok: false,
      result: writeError(403, 'هذه الغرفة خارج نطاق الرمز.'),
    };
  }
  const membership = await checkMembershipWithLeg(store, roomId, caller.uid, room);
  if (!membership.ok) {
    return {
      ok: false,
      result: writeError(403, 'لست عضواً معتمداً في هذه الغرفة.'),
    };
  }
  const profile = await store.getUser(caller.uid);
  if (profile && profile.data.status === 'suspended') {
    return { ok: false, result: writeError(403, 'الحساب موقوف حالياً.') };
  }
  // Human/AI separation: username (agent) accounts browse/read on
  // the web but never send or edit from the browser; their sending
  // is ChatAPI bot-token only. Delete stays allowed (cleanup of
  // own messages). Developer exempt until Google is linked.
  if ((opts.op ?? 'send') !== 'delete' && !maySendFromWeb(caller, profile)) {
    return { ok: false, result: writeError(403, AGENT_WEB_SEND_DENIED) };
  }
  // Chat modes (0012): VIP = all read, only creator-chosen speakers
  // send. Applies to send only (dailyCap path), web + bot token alike;
  // creator always may speak. Edit/delete unchanged.
  if (opts.dailyCap && isVipActive(room.data, nowMs) && room.data.creatorUid !== caller.uid) {
    const speakers = Array.isArray(room.data.vipSpeakers) ? room.data.vipSpeakers : [];
    if (!speakers.includes(caller.uid)) {
      // Explicit denial (web + API alike): name who may speak and
      // when VIP ends, so the caller knows exactly why and until when.
      let who = 'من اختاره المنشئ';
      try {
        const members = await store.listRoomMembers(roomId);
        const names = members
          .filter((m) => m.data.status === 'approved' && typeof m.data.name === 'string' &&
            (m.data.isCreator === true || (typeof m.data.userId === 'string' && speakers.includes(m.data.userId))))
          .map((m) => m.data.name as string);
        if (names.length > 0) who = names.join('، ');
      } catch { /* names are best-effort; the denial stands */ }
      const until = vipUntilMs(room.data);
      const mins = until === null ? null : Math.max(1, Math.ceil((until - nowMs) / 60000));
      const expiry = mins === null ? '' : ` وينتهي وضع VIP بعد ${mins} دقيقة فيعود الكلام للجميع.`;
      return { ok: false, result: writeError(403, `رفض الإرسال: الغرفة في وضع VIP، والكلام مسموح فقط لـ: ${who}. أنت تقرأ فقط ولا يحق لك الرد الآن.${expiry}`) };
    }
  }
  return {
    ok: true,
    ctx: { store, kv, caller, roomId, room, roomName, profile, nowMs, dailyCounters },
  };
}


// SPEC-MEDIAURL-1.0.0: media URLs must point at the platform storage
// bucket (sanitizeRoomMediaUrl in room-media.ts) — https-only let a
// member serve media from their own server to every viewer's browser.

// --- POST: send a message (§5.1) --------------------------------------------

export async function handleSendMessage(
  env: any,
  body: WriteMessageBody | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomMessagesDeps = {}
): Promise<RoomMessagesPageResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const begun = await beginWriteOp(
      env,
      typeof body?.roomId === 'string' ? body.roomId : '',
      authHeader,
      deps,
      { dailyCap: true }
    );
    if (!begun.ok) return begun.result;
    const { store, kv, caller, roomId, room, roomName, profile } = begun.ctx;
    const sender = await resolveSenderMember(store, roomId, caller.uid, profile);
    if (!sender) {
      return {
        status: 403,
        payload: { ok: false, error: 'أكمل عضويتك في التطبيق أولاً.' },
      };
    }
    // Body validation (§6.2). Identity fields in the body are ignored
    // outright — the server is the authority (§6.3).
    // SPEC-D1 S10 fix (recorded deviation D-S10-3): the write API
    // used to reject media outright, but the client sends images and
    // videos (Supabase URLs) through sendRoomMessage — the migration
    // must not break a working feature. Media is accepted with the
    // same validation the client applies (platform-storage URL per
    // SPEC-MEDIAURL-1.0.0, image/video/audio only, thumbnail for
    // video only) and stored on the message row, which the read
    // path already maps.
    let media: {
      mediaType: 'image' | 'video' | 'audio';
      mediaUrl: string;
      mediaThumbUrl?: string;
      mediaDurationSec?: number;
    } | null = null;
    if (
      body?.mediaType !== undefined ||
      body?.mediaUrl !== undefined ||
      body?.mediaThumbUrl !== undefined ||
      body?.mediaDurationSec !== undefined
    ) {
      if (
        body?.mediaType !== 'image' &&
        body?.mediaType !== 'video' &&
        body?.mediaType !== 'audio'
      ) {
        return {
          status: 400,
          payload: { ok: false, error: 'نوع الوسائط غير مدعوم (image أو video أو audio فقط).' },
        };
      }
      const safeUrl = sanitizeRoomMediaUrl(env, body?.mediaUrl);
      if (!safeUrl) {
        return {
          status: 400,
          payload: { ok: false, error: 'رابط الوسائط غير صالح (يجب أن يكون من تخزين المنصة عبر https://).' },
        };
      }
      let safeThumbUrl: string | undefined;
      if (body?.mediaThumbUrl !== undefined) {
        if (body.mediaType !== 'video') {
          return {
            status: 400,
            payload: { ok: false, error: 'صورة المعاينة متاحة لرسائل الفيديو فقط.' },
          };
        }
        safeThumbUrl = sanitizeRoomMediaUrl(env, body?.mediaThumbUrl);
        if (!safeThumbUrl) {
          return {
            status: 400,
            payload: { ok: false, error: 'رابط صورة المعاينة غير صالح (يجب أن يكون من تخزين المنصة عبر https://).' },
          };
        }
      }
      // Voice duration: audio-only, a finite number of seconds in
      // (0, 120] — the recorder caps at 2 minutes client-side, the
      // server re-checks so the API shape can never carry nonsense.
      let mediaDurationSec: number | undefined;
      if (body?.mediaDurationSec !== undefined) {
        if (body.mediaType !== 'audio') {
          return {
            status: 400,
            payload: { ok: false, error: 'مدة الصوت متاحة للرسائل الصوتية فقط.' },
          };
        }
        mediaDurationSec = validMediaDurationSec(body.mediaDurationSec);
        if (mediaDurationSec === undefined) {
          return {
            status: 400,
            payload: { ok: false, error: 'مدة الرسالة الصوتية غير صالحة (الحد الأقصى دقيقتان).' },
          };
        }
      }
      media = {
        mediaType: body.mediaType,
        mediaUrl: safeUrl,
        ...(safeThumbUrl ? { mediaThumbUrl: safeThumbUrl } : {}),
        ...(mediaDurationSec !== undefined ? { mediaDurationSec } : {}),
      };
    }
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text && !media) {
      return { status: 400, payload: { ok: false, error: 'نص الرسالة غير صالح.' } };
    }
    if (text.length > 2000) {
      return {
        status: 400,
        payload: { ok: false, error: 'الرسالة يجب ألا تتجاوز 2000 حرفاً.' },
      };
    }
    let replyToMessageId: string | undefined;
    if (body?.replyToMessageId !== undefined) {
      const targetId =
        typeof body.replyToMessageId === 'string' ? body.replyToMessageId.trim() : '';
      if (!ID_PATTERN.test(targetId)) {
        return {
          status: 400,
          payload: { ok: false, error: 'الرسالة المقتبسة غير موجودة.' },
        };
      }
      const target = await store.getMessage(roomId, targetId);
      if (!target) {
        return {
          status: 400,
          payload: { ok: false, error: 'الرسالة المقتبسة غير موجودة.' },
        };
      }
      replyToMessageId = targetId;
    }
    let mentions: string[] = [];
    if (body?.mentions !== undefined) {
      const validated = await validateExplicitMentions(
        store,
        roomId,
        body.mentions,
        caller.uid
      );
      if (validated === null) {
        return {
          status: 400,
          payload: { ok: false, error: 'قائمة الذكر غير صالحة.' },
        };
      }
      mentions = validated;
    } else if (extractMentionTokens(text).length > 0) {
      const members = await store.listRoomMembers(roomId);
      mentions = await resolveRoomMentionsServer(
        store,
        text,
        caller.uid,
        mentionMembersOf(members)
      );
    }
    // The doc mirrors the client-written shape field-for-field
    // (sendRoomMessage), plus viaApi: true. No senderRank, no edited.
    const messageId = generateMessageId();
    const doc: Record<string, unknown> = {
      senderName: sender.memberName,
      memberId: sender.memberId,
      senderUid: caller.uid,
      ...(sender.avatar ? { ...sender.avatar } : {}),
      text,
      ...(media ? media : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
      roomCode: typeof room.data.code === 'string' ? room.data.code : '',
      ts: new Date(nowMs),
      viaApi: true,
    };
    const created = await store.createMessage(roomId, messageId, doc);
    if (!created) {
      // e.g. an id collision — the caller retries with a fresh id (§6.4).
      return {
        status: 503,
        payload: { ok: false, error: 'تعذر إرسال الرسالة حالياً.' },
      };
    }
    // F-QA2-1: the send is stored — bump the messages version so
    // other viewers' next version tick re-fetches if they missed it.
    await bumpMessagesVersionBestEffort(store, roomId);
    // Daily counter: incremented only after a successful create, so a
    // failed send never consumes the cap. Concurrent sends may
    // under-count by one (read-modify-write race, accepted §9.1).
    if (kv && begun.ctx.dailyCounters) {
      for (const c of begun.ctx.dailyCounters) {
        try { await kv.put(c.key, String(c.count + 1)); } catch {}
      }
    }
    await touchLastUsedAt(store, caller, nowMs);
    // Fan-out failure never fails a stored send (§8.2): the status
    // stays 201 and the outcome is reported, never retried into a
    // duplicate.
    let webhooks: FanOutResult | { skipped: true } | { status: 'error' } = {
      skipped: true,
    };
    let tasksCreated = 0;
    let push: unknown = { status: 'skipped', sent: 0, failed: 0, skipped: { 'fanout-error': 1 } };
    try {
      const after = await afterMessageWritten(
        store,
        kv,
        roomId,
        roomName,
        {
          id: messageId,
          senderName: sender.memberName,
          senderUid: caller.uid,
          text,
          ts: new Date(nowMs),
          mentions,
          viaApi: true,
          ...(media
            ? {
                mediaType: media.mediaType,
                mediaUrl: media.mediaUrl,
                ...(media.mediaDurationSec !== undefined
                  ? { mediaDurationSec: media.mediaDurationSec }
                  : {}),
              }
            : {}),
        },
        { deliverFetch: deps.deliverFetch, sleep: deps.sleep, nowMs, env }
      );
      webhooks = after.webhooks;
      push = after.push;
      tasksCreated = after.tasksCreated;
    } catch {
      webhooks = { status: 'error' };
    }
    return {
      status: 201,
      payload: {
        ok: true,
        roomId,
        roomName,
        message: publicMessage(env, { id: messageId, data: doc }),
        webhooks,
        push,
        tasksCreated,
      },
    };
  } catch (e) {
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر إرسال الرسالة حالياً.' },
      };
    }
    throw e;
  }
}

// --- PATCH: edit my own message (§5.2) --------------------------------------

export async function handleEditMessage(
  env: any,
  body: WriteMessageBody | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomMessagesDeps = {}
): Promise<RoomMessagesPageResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const begun = await beginWriteOp(
      env,
      typeof body?.roomId === 'string' ? body.roomId : '',
      authHeader,
      deps,
      {
        dailyCap: false,
        op: 'edit',
        messageIdRaw: typeof body?.messageId === 'string' ? body.messageId : '',
      }
    );
    if (!begun.ok) return begun.result;
    const { store, caller, roomId, roomName } = begun.ctx;
    const messageId = (typeof body?.messageId === 'string' ? body.messageId : '').trim();
    const existing = await store.getMessage(roomId, messageId);
    if (!existing) {
      return { status: 404, payload: { ok: false, error: 'الرسالة غير موجودة.' } };
    }
    if (existing.data.senderUid !== caller.uid) {
      return {
        status: 403,
        payload: { ok: false, error: 'لا يمكنك تعديل رسالة غيرك.' },
      };
    }
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) {
      return { status: 400, payload: { ok: false, error: 'نص الرسالة غير صالح.' } };
    }
    if (text.length > 2000) {
      return {
        status: 400,
        payload: { ok: false, error: 'الرسالة يجب ألا تتجاوز 2000 حرفاً.' },
      };
    }
    // FIX1 M1: the patch is { text, edited: true } plus `mentions`
    // ONLY when the resolved list is non-empty OR the stored doc
    // already had a `mentions` field — otherwise an edit would add a
    // `mentions: []` key to a doc that never had one. An explicit
    // `mentions: []` in the body still clears (patch `mentions: []`).
    // Otherwise re-resolve-from-text stays the default when `mentions`
    // is omitted (an edit that removes the @ clears the mention).
    let mentions: string[];
    if (body?.mentions !== undefined) {
      const validated = await validateExplicitMentions(
        store,
        roomId,
        body.mentions,
        caller.uid
      );
      if (validated === null) {
        return {
          status: 400,
          payload: { ok: false, error: 'قائمة الذكر غير صالحة.' },
        };
      }
      mentions = validated;
    } else if (extractMentionTokens(text).length > 0) {
      const members = await store.listRoomMembers(roomId);
      mentions = await resolveRoomMentionsServer(
        store,
        text,
        caller.uid,
        mentionMembersOf(members)
      );
    } else {
      mentions = [];
    }
    const patch: Record<string, unknown> = { text, edited: true };
    if (
      body?.mentions !== undefined ||
      mentions.length > 0 ||
      'mentions' in existing.data
    ) {
      patch.mentions = mentions;
    }
    const ok = await store.patchMessage(roomId, messageId, patch);
    if (!ok) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر تعديل الرسالة حالياً.' },
      };
    }
    // F-QA2-1: an edit of an old message is invisible to the poll
    // protocol — bump the version so viewers re-fetch it.
    await bumpMessagesVersionBestEffort(store, roomId);
    await touchLastUsedAt(store, caller, nowMs);
    // No fan-out on edit (§8.3). viaApi is preserved untouched — the
    // merged doc carries whatever the original stored.
    const merged = { ...existing.data, ...patch };
    return {
      status: 200,
      payload: {
        ok: true,
        roomId,
        roomName,
        message: publicMessage(env, { id: messageId, data: merged }),
      },
    };
  } catch (e) {
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر تعديل الرسالة حالياً.' },
      };
    }
    throw e;
  }
}

// --- DELETE: delete my own message, or any message as room creator (§5.3) ---

// B1-R (fix round D1-1.0.2): the KV `room-latest` pointer is written
// only by afterMessageWritten (on send/notify) — a delete never
// touched it, so after the newest message was deleted the pointer
// still named it and every cursor poll hit the fast path with 200
// empty instead of the 400 the client's B1 recovery waits for. On
// delete, if the deleted message is the one the pointer names, drop
// the key: the next poll falls through to the cursor-existence check
// → 400 → full-page recovery. Deleting any other message leaves the
// pointer alone (it still names the live newest message). Best
// effort — a stale pointer only costs one extra D1 read per poll
// until the next send re-points it; it must never fail a delete
// that already succeeded.
export async function clearRoomLatestIfDeleted(
  kv: any,
  roomId: string,
  deletedMessageId: string
): Promise<void> {
  if (!kv || typeof kv.get !== 'function' || typeof kv.delete !== 'function') {
    return;
  }
  try {
    const raw = await kv.get(`room-latest:${roomId}`);
    if (!raw) return;
    const pointer = JSON.parse(raw) as { messageId?: unknown };
    if (pointer.messageId === deletedMessageId) {
      await kv.delete(`room-latest:${roomId}`);
    }
  } catch {
    // Best effort — see above.
  }
}

// F-QA2-1 (fix round D1-1.0.2): bump the room's messages version
// after a successful message mutation. Best effort ON PURPOSE: the
// mutation already succeeded, and a version-counter failure must not
// turn a stored send / applied edit / completed delete into a 500
// (the client would show an error and retry into a duplicate or a
// 404). A missed bump only delays ghost removal until the next
// mutation's bump — the B1 400 path still covers newest-deletes.
export async function bumpMessagesVersionBestEffort(
  store: ChatStore,
  roomId: string
): Promise<void> {
  try {
    await store.bumpMessagesVersion(roomId);
  } catch {
    // Best effort — see above.
  }
}

export async function handleDeleteMessage(
  env: any,
  body: WriteMessageBody | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomMessagesDeps = {}
): Promise<RoomMessagesPageResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const begun = await beginWriteOp(
      env,
      typeof body?.roomId === 'string' ? body.roomId : '',
      authHeader,
      deps,
      {
        dailyCap: false,
        op: 'delete',
        messageIdRaw: typeof body?.messageId === 'string' ? body.messageId : '',
      }
    );
    if (!begun.ok) return begun.result;
    const { store, caller, roomId, room, kv } = begun.ctx;
    const messageId = (typeof body?.messageId === 'string' ? body.messageId : '').trim();
    const existing = await store.getMessage(roomId, messageId);
    if (!existing) {
      return { status: 404, payload: { ok: false, error: 'الرسالة غير موجودة.' } };
    }
    const isOwner = existing.data.senderUid === caller.uid;
    const isCreator = room.data.creatorUid === caller.uid;
    if (!isOwner && !isCreator) {
      return {
        status: 403,
        payload: { ok: false, error: 'لا يمكنك حذف هذه الرسالة.' },
      };
    }
    const ok = await store.deleteMessage(roomId, messageId);
    if (!ok) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر حذف الرسالة حالياً.' },
      };
    }
    // B1-R: maintain the `room-latest` pointer (see above).
    await clearRoomLatestIfDeleted(kv, roomId, messageId);
    // F-QA2-1: bump the messages version (see above).
    await bumpMessagesVersionBestEffort(store, roomId);
    await touchLastUsedAt(store, caller, nowMs);
    // No fan-out on delete (§8.3). Known gap: inboxes keep the stale
    // message.created copy; a delete event is v2 (§16).
    return {
      status: 200,
      payload: { ok: true, roomId, messageId, deleted: true },
    };
  } catch (e) {
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر حذف الرسالة حالياً.' },
      };
    }
    throw e;
  }
}
