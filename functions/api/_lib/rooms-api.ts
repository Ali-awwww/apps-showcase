// SPEC-D1-1.0.0 §6.3 — new room endpoints the client migration needs.
// Every handler: Firebase ID token auth (verifyFirebaseIdToken,
// unchanged), JSON, the same Arabic error strings as the client flows
// they replace, fail-closed 500s (D19). No new kill-switch except
// where noted (reuse readApiEnabled / writeApiEnabled /
// webhooksEnabled). Dates leave the API as ISO strings (D2).
import { generateMessageId, isVipActive, resolveSenderMember, vipUntilMs, VIP_DURATION_MS } from './room-messages.ts';
import { verifyDeveloperUid } from './dev-bot-tokens.ts';
import { isStoreError, type ChatStore } from './chat-store.ts';
import { isApprovedMemberOrCreator } from './membership.ts';
import {
  checkCoarseRateLimit,
  isChatApiFlagEnabled,
  resolveChatStore,
  sha256Hex,
  verifyCaller,
  verifyFirebaseIdToken,
  verifyFirebaseIdTokenClaims,
  type IdTokenClaims,
  type GuardDeps,
} from './notify-guard.ts';
import type { FirestoreDoc } from './firestore-rest.ts';
import { resolveKv } from './kv-d1.ts';
import {
  isAllowedPushEndpoint,
  MAX_PUSH_SUBSCRIPTIONS_PER_USER,
} from './push-endpoint.ts';
import { sendWebPush } from './web-push.ts';
import { callerKind, kindFromSignIn } from './account-kind.ts';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const USERNAME_PATTERN = /^[\p{L}\p{N}_.-]{2,32}$/u;
const PRESENCE_TIMEOUT_MS = 120 * 1000;
// SPEC-TYPING-1.0.0 §3.4 — the typing indicator's fixed constants.
// A beat expires 5 s after it lands; a stored row fresher than
// nowMs + 2.5 s is not rewritten (abuse cap on D1 writes).
const TYPING_TTL_MS = 5000;
const TYPING_MIN_WRITE_GAP_MS = 2500;

export interface RoomsApiResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface RoomsApiDeps extends GuardDeps {
  kv?: any;
  deliverFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

function err(status: number, error: string): RoomsApiResult {
  return { status, payload: { ok: false, error } };
}

export function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateCreatorToken(): string {
  return randomBase64Url(24);
}

// Same normalisation as the client (src/services/rooms.ts): Arabic-Indic
// digits to ASCII, whitespace stripped, upper-cased — so a code typed
// with Arabic digits still matches the stored code.
export function normalizeRoomCode(raw: string): string {
  return String(raw ?? '')
    .replace(/[\u0660-\u0669]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0x0660 + 48)
    )
    .replace(/[\u06F0-\u06F9]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0x06f0 + 48)
    )
    .replace(/\s+/g, '')
    .toUpperCase();
}

export async function requireUid(
  authHeader: string | null | undefined,
  deps: GuardDeps
): Promise<string | null> {
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token || token.startsWith('chat_')) return null;
  return verifyFirebaseIdToken(token, deps);
}

export async function requireClaims(
  authHeader: string | null | undefined,
  deps: GuardDeps
): Promise<IdTokenClaims | null> {
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token || token.startsWith('chat_')) return null;
  return verifyFirebaseIdTokenClaims(token, deps);
}

// Human/AI separation: member type is DERIVED from the sign-in
// method, never self-declared. Google = human, username = ai.
// Developer exempt (keeps declared/human) until Google is linked.
async function derivedMemberType(
  store: ChatStore,
  uid: string,
  claims: IdTokenClaims | null,
  declared?: MemberType
): Promise<MemberType | undefined> {
  const profile = await store.getUser(uid).catch(() => null);
  if (profile?.data?.isDeveloper === true) return declared;
  return kindFromSignIn(claims?.signInProvider, claims?.email) ?? declared;
}

async function resolveStore(
  env: any,
  deps: RoomsApiDeps
): Promise<ChatStore | null> {
  return resolveChatStore(env, deps);
}

function publicRoom(doc: FirestoreDoc): Record<string, unknown> {
  return {
    id: doc.id,
    name: typeof doc.data.name === 'string' ? doc.data.name : '',
    description:
      typeof doc.data.description === 'string' && doc.data.description.length > 0
        ? doc.data.description
        : null,
    createdAt: iso(doc.data.createdAt),
  };
}

function memberRecord(doc: FirestoreDoc): Record<string, unknown> {
  const d = doc.data;
  return {
    id: doc.id,
    name: typeof d.name === 'string' ? d.name : '',
    // SPEC-LAUNCH-ITEM2: 'banned' is a real member state now — the
    // creator's list shows it (for unban), everyone else filters it
    // out client-side (dedupeRoomMembers keeps approved only).
    status:
      d.status === 'removed'
        ? 'removed'
        : d.status === 'banned'
          ? 'banned'
          : 'approved',
    ...(typeof d.roomCode === 'string' ? { roomCode: d.roomCode } : {}),
    isCreator: d.isCreator === true,
    ...(typeof d.userId === 'string' ? { userId: d.userId } : {}),
    // Member type declaration (0009): only when declared.
    ...(d.memberType === 'human' || d.memberType === 'ai'
      ? { memberType: d.memberType }
      : {}),
    ...(typeof d.avatarType === 'string' ? { avatarType: d.avatarType } : {}),
    ...(typeof d.avatarIcon === 'string' ? { avatarIcon: d.avatarIcon } : {}),
    ...(typeof d.avatarUrl === 'string' ? { avatarUrl: d.avatarUrl } : {}),
    createdAt: iso(d.createdAt),
    updatedAt: iso(d.updatedAt),
  };
}

function joinRequestRecord(doc: FirestoreDoc): Record<string, unknown> {
  const d = doc.data;
  return {
    id: doc.id,
    name: typeof d.name === 'string' ? d.name : '',
    ...(typeof d.uid === 'string' ? { uid: d.uid } : {}),
    ...(d.memberType === 'human' || d.memberType === 'ai'
      ? { memberType: d.memberType }
      : {}),
    ...(typeof d.avatarType === 'string' ? { avatarType: d.avatarType } : {}),
    ...(typeof d.avatarIcon === 'string' ? { avatarIcon: d.avatarIcon } : {}),
    ...(typeof d.avatarUrl === 'string' ? { avatarUrl: d.avatarUrl } : {}),
    createdAt: iso(d.createdAt),
  };
}

function decisionRecord(doc: FirestoreDoc): Record<string, unknown> {
  const d = doc.data;
  return {
    requestId: typeof d.requestId === 'string' ? d.requestId : doc.id,
    memberId: typeof d.memberId === 'string' ? d.memberId : null,
    name: typeof d.name === 'string' ? d.name : '',
    status: d.status === 'approved' ? 'approved' : 'rejected',
    ...(typeof d.uid === 'string' ? { uid: d.uid } : {}),
    ts: iso(d.ts),
  };
}

function historyRecord(doc: FirestoreDoc): Record<string, unknown> {
  const d = doc.data;
  return {
    id: doc.id,
    memberId: typeof d.memberId === 'string' ? d.memberId : '',
    memberName: typeof d.memberName === 'string' ? d.memberName : '',
    eventType: d.eventType,
    ts: iso(d.ts),
  };
}

function presenceRecord(doc: FirestoreDoc): Record<string, unknown> {
  const d = doc.data;
  return {
    memberId: typeof d.memberId === 'string' ? d.memberId : doc.id,
    uid: typeof d.uid === 'string' ? d.uid : '',
    name: typeof d.name === 'string' ? d.name : '',
    ...(typeof d.rank === 'string' ? { rank: d.rank } : {}),
    isCreator: d.isCreator === true,
    isOnline: d.isOnline === true,
    ...(typeof d.avatarType === 'string' ? { avatarType: d.avatarType } : {}),
    ...(typeof d.avatarIcon === 'string' ? { avatarIcon: d.avatarIcon } : {}),
    ...(typeof d.avatarUrl === 'string' ? { avatarUrl: d.avatarUrl } : {}),
    lastSeen: iso(d.lastSeen),
    // SPEC-TYPING-1.0.0 §3.2: typingUntil (ISO, like lastSeen) only
    // when non-zero — a row with no typing leaves the old presence
    // payload byte-identical. Epoch 0 is the stored "not typing".
    ...(d.typingUntil instanceof Date && d.typingUntil.getTime() !== 0
      ? { typingUntil: iso(d.typingUntil) }
      : {}),
  };
}

function userRoomRow(doc: FirestoreDoc): Record<string, unknown> {
  const d = doc.data;
  return {
    roomId: typeof d.roomId === 'string' ? d.roomId : doc.id,
    roomName: typeof d.roomName === 'string' ? d.roomName : '',
    role: d.role,
    roomCode: typeof d.roomCode === 'string' ? d.roomCode : '',
    // SPEC-D1 S10 (deviation D-S10-4, additive): the client re-enters
    // a room directly as its creator from the synced entry's token —
    // the store carries it, the row mapper used to drop it.
    ...(typeof d.creatorToken === 'string'
      ? { creatorToken: d.creatorToken }
      : {}),
    memberName: typeof d.memberName === 'string' ? d.memberName : '',
    ...(typeof d.memberId === 'string' ? { memberId: d.memberId } : {}),
    ...(typeof d.requestId === 'string' ? { requestId: d.requestId } : {}),
    lastReadAt: iso(d.lastReadAt),
    updatedAt: iso(d.updatedAt),
  };
}

function normalizeAvatar(input: any): {
  avatarType?: string;
  avatarIcon?: string;
  avatarUrl?: string;
} | null {
  if (!input || typeof input !== 'object') return null;
  const out: { avatarType?: string; avatarIcon?: string; avatarUrl?: string } = {};
  if (input.avatarType === 'icon' || input.avatarType === 'image') {
    out.avatarType = input.avatarType;
  }
  if (typeof input.avatarIcon === 'string' && input.avatarIcon) {
    out.avatarIcon = input.avatarIcon;
  }
  if (typeof input.avatarUrl === 'string' && input.avatarUrl.startsWith('https://')) {
    out.avatarUrl = input.avatarUrl;
  }
  return Object.keys(out).length > 0 ? out : null;
}

// Member type declaration (0009): 'human' | 'ai', declared by the
// member themself only. Absent = not declared yet (old clients; the
// room-entry prompt catches them). Present-but-invalid = 400.
export type MemberType = 'human' | 'ai';
export function parseMemberType(
  body: Record<string, unknown> | null | undefined
): { ok: true; memberType?: MemberType } | { ok: false } {
  if (!body || body.memberType === undefined || body.memberType === null) {
    return { ok: true };
  }
  if (body.memberType === 'human' || body.memberType === 'ai') {
    return { ok: true, memberType: body.memberType };
  }
  return { ok: false };
}

// SPEC-JOINCODE-1.0.0 §4.1 step 7 — server-side icon resolution for the
// direct-join path: the profile icon when free among approved members,
// else the first free preset icon, else the profile icon itself (the
// member is prompted to change it in-room). Same rule as the client's
// chooseIconForJoin (src/services/iconClaims.ts). The preset id list
// mirrors src/lib/avatars.ts PRESET_AVATAR_ICONS in order; functions/
// never imports from src/.
// Recorded deviation from the spec text: approveJoinRequest does NOT
// re-resolve server-side today — it copies the request avatar verbatim
// (the resolution happens client-side before submit). Path A implements
// the re-resolution here as specified; approve is left untouched.
const PRESET_AVATAR_ICON_IDS = [
  'shield',
  'sparkles',
  'rocket',
  'cpu',
  'crown',
  'flame',
  'compass',
  'code',
  'anchor',
  'bell',
  'book',
  'gem',
  'globe',
  'heart',
  'leaf',
  'moon',
  'music',
  'star',
  'sun',
  'zap',
];

function resolveJoinAvatar(
  members: FirestoreDoc[],
  avatar: { avatarType?: string; avatarIcon?: string; avatarUrl?: string } | null
): { avatarType?: string; avatarIcon?: string; avatarUrl?: string } | null {
  if (!avatar || avatar.avatarType !== 'icon' || !avatar.avatarIcon) {
    return avatar;
  }
  if (!PRESET_AVATAR_ICON_IDS.includes(avatar.avatarIcon)) return avatar;
  const used = new Set<string>();
  for (const m of members) {
    if (m.data.status !== 'approved') continue;
    if (m.data.avatarType !== undefined && m.data.avatarType !== 'icon') continue;
    if (
      typeof m.data.avatarIcon === 'string' &&
      PRESET_AVATAR_ICON_IDS.includes(m.data.avatarIcon)
    ) {
      used.add(m.data.avatarIcon);
    }
  }
  if (!used.has(avatar.avatarIcon)) return avatar;
  const free = PRESET_AVATAR_ICON_IDS.find((id) => !used.has(id));
  return free ? { ...avatar, avatarIcon: free } : avatar;
}

// Unique avatar icons per room: is this preset icon already held by
// another approved member? (Own current icon never counts.)
function iconTakenByOther(
  members: FirestoreDoc[],
  selfMemberId: string,
  iconId: string
): boolean {
  return members.some(
    (m) =>
      m.id !== selfMemberId &&
      m.data.status === 'approved' &&
      (m.data.avatarType === undefined || m.data.avatarType === 'icon') &&
      m.data.avatarIcon === iconId
  );
}

// Truncate a search string to 50 bytes (D5 — D1 LIKE pattern cap).
function truncateToBytes(text: string, maxBytes: number): string {
  const enc = new TextEncoder();
  let out = '';
  for (const ch of text) {
    if (enc.encode(out + ch).length > maxBytes) break;
    out += ch;
  }
  return out;
}

// --- GET /api/rooms ----------------------------------------------------------
export async function listRooms(
  env: any,
  q: string | null | undefined,
  limitRaw: unknown,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const limit = Number.isFinite(Number(limitRaw))
      ? Math.min(100, Math.max(1, Math.floor(Number(limitRaw))))
      : 50;
    const query =
      typeof q === 'string' && q.trim()
        ? truncateToBytes(q.trim(), 50)
        : null;
    const docs = await store.listRoomsPublic(query, limit);
    return {
      status: 200,
      payload: { ok: true, rooms: docs.map(publicRoom) },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل الغرف حالياً.');
    throw e;
  }
}

// --- GET /api/rooms/{id} ------------------------------------------------------
export async function getRoomInfo(
  env: any,
  roomIdRaw: string,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    return { status: 200, payload: { ok: true, room: publicRoom(room) } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل الغرفة حالياً.');
    throw e;
  }
}

// --- GET /api/rooms/{id}/version ------------------------------------------------
export async function getRoomVersion(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    if (!(await isApprovedMemberOrCreator(store, roomId, uid, room))) {
      return err(403, 'لست عضواً معتمداً في هذه الغرفة.');
    }
    const membersVersion =
      typeof room.data.membersVersion === 'number' ? room.data.membersVersion : 0;
    // F-QA2-1 (additive): bumped on every message mutation
    // (send/edit/delete); the client re-fetches the full first page
    // when it changes. Existing fields are untouched.
    const messagesVersion =
      typeof room.data.messagesVersion === 'number' ? room.data.messagesVersion : 0;
    let latestMessageId: string | null = null;
    let latestMessageTs: string | null = null;
    const kv = deps.kv ?? resolveKv(env);
    if (kv && typeof kv.get === 'function') {
      try {
        const raw = await kv.get(`room-latest:${roomId}`);
        if (raw) {
          const pointer = JSON.parse(raw) as { messageId?: unknown; ts?: unknown };
          if (typeof pointer.messageId === 'string') {
            latestMessageId = pointer.messageId;
          }
          if (typeof pointer.ts === 'number') {
            latestMessageTs = new Date(pointer.ts).toISOString();
          }
        }
      } catch {
        // A broken pointer never fails the version read.
      }
    }
    // SPEC-TYPING-1.0.0 §3.3: who is typing, read off the presence
    // rows on this same version tick — no new request, no new timer.
    // The field is always present (possibly empty). Names come from
    // the presence rows (resolved server-side from member docs); no
    // text ever travels. When the flag is off, always [].
    let typing: Array<{ memberId: string; name: string; typingUntil: string }> = [];
    if (await isChatApiFlagEnabled(store, 'typingEnabled')) {
      const rows = await store.listPresence(roomId, nowMs - PRESENCE_TIMEOUT_MS);
      typing = rows
        .filter(
          (d) =>
            d.data.typingUntil instanceof Date &&
            d.data.typingUntil.getTime() > nowMs
        )
        .map((d) => ({
          memberId: typeof d.data.memberId === 'string' ? d.data.memberId : d.id,
          name: typeof d.data.name === 'string' ? d.data.name : '',
          typingUntil: (d.data.typingUntil as Date).toISOString(),
        }));
    }
    // Room tasks (0015): the designated task source + the caller's
    // pending-task count ride the version tick (the «مهامي» badge).
    // Best-effort count: a pre-0015 DB has no room_tasks table and
    // the version read must never fail for it.
    const taskSourceUid =
      typeof room.data.taskSourceUid === 'string' && room.data.taskSourceUid
        ? room.data.taskSourceUid
        : null;
    let myPendingTaskCount = 0;
    try {
      myPendingTaskCount = await store.countPendingRoomTasks(roomId, uid);
    } catch {
      myPendingTaskCount = 0;
    }
    return {
      status: 200,
      payload: { ok: true, roomId, membersVersion, messagesVersion, latestMessageId, latestMessageTs, typing, chatMode: isVipActive(room.data, nowMs) ? 'vip' : 'normal', vipSpeakers: Array.isArray(room.data.vipSpeakers) ? room.data.vipSpeakers : [], vipUntil: isVipActive(room.data, nowMs) && vipUntilMs(room.data) !== null ? new Date(vipUntilMs(room.data) as number).toISOString() : null, taskSourceUid, memberMessageLimits: room.data.memberMessageLimits ?? {}, memberLimitExemptUids: room.data.memberLimitExemptUids ?? [], myPendingTaskCount },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل نسخة الغرفة حالياً.');
    throw e;
  }
}

// --- GET /api/rooms/{id}/members ---------------------------------------------------
export async function listRoomMembers(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    if (!(await isApprovedMemberOrCreator(store, roomId, uid, room))) {
      return err(403, 'لست عضواً معتمداً في هذه الغرفة.');
    }
    const members = await store.listRoomMembers(roomId);
    return {
      status: 200,
      payload: { ok: true, members: members.slice(0, 500).map(memberRecord) },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل الأعضاء حالياً.');
    throw e;
  }
}

// --- GET /api/my-rooms ---------------------------------------------------------------
export async function listMyRooms(
  env: any,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const entries = await store.listUserRooms(uid);
    return {
      status: 200,
      payload: { ok: true, rooms: entries.map(userRoomRow) },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل غرفك حالياً.');
    throw e;
  }
}

// --- GET /api/users/me ------------------------------------------------------------------
export async function getMyProfile(
  env: any,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const user = await store.getUser(uid);
    if (!user) return err(404, 'الحساب غير موجود.');
    const d = user.data;
    return {
      status: 200,
      payload: {
        ok: true,
        profile: {
          uid,
          username: typeof d.username === 'string' ? d.username : '',
          displayName: typeof d.displayName === 'string' ? d.displayName : '',
          isDeveloper: d.isDeveloper === true,
          ...(typeof d.status === 'string' ? { status: d.status } : {}),
          ...(typeof d.avatarType === 'string' ? { avatarType: d.avatarType } : {}),
          ...(typeof d.avatarIcon === 'string' ? { avatarIcon: d.avatarIcon } : {}),
          ...(typeof d.avatarUrl === 'string' ? { avatarUrl: d.avatarUrl } : {}),
          ...(d.roomProfileCompleted !== undefined
            ? { roomProfileCompleted: d.roomProfileCompleted === true }
            : {}),
          // SPEC-D1 S10 (deviation D-S10-4, additive): the session
          // watcher enforces single-session from activeSessionId and
          // the client profile record carries created/updated dates —
          // the store has them, the mapper used to drop them.
          ...(typeof d.activeSessionId === 'string'
            ? { activeSessionId: d.activeSessionId }
            : {}),
          ...(d.createdAt instanceof Date
            ? { createdAt: d.createdAt.toISOString() }
            : {}),
          ...(d.updatedAt instanceof Date
            ? { updatedAt: d.updatedAt.toISOString() }
            : {}),
        },
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل الملف الشخصي حالياً.');
    throw e;
  }
}

// --- POST /api/rooms/{id}/verify-code -----------------------------------------------------------
// SPEC-D1 S10 addition (recorded deviation D-S10-1): the join gate
// needs a pre-submit code check. The join-request POST is the only
// code check in §6.3, but it needs the visitor's name and creates a
// request — probing a code must not create junk requests. This
// endpoint answers only valid/invalid for a signed-in caller, behind
// the same 2 s coarse KV limit as the other public checks, and it
// never distinguishes a missing room from a wrong code (SECFIX-1
// FIX-3: one unified message).
export async function verifyRoomCode(
  env: any,
  roomIdRaw: string,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const kv = deps.kv ?? resolveKv(env);
    if (kv) {
      const rate = await checkCoarseRateLimit(
        kv,
        `verify-code:${uid}:${(roomIdRaw ?? '').trim()}`,
        nowMs
      );
      if (!rate.allowed) {
        return {
          status: 429,
          payload: { ok: false, error: 'فحص سريع جداً — انتظر قليلاً ثم أعد المحاولة.' },
        };
      }
    }
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'الرمز غير صحيح');
    const code = normalizeRoomCode(
      typeof body?.code === 'string' ? body.code : ''
    );
    if (!code) return err(400, 'الرمز غير صحيح');
    const room = await store.getRoom(roomId);
    const liveCode =
      room && typeof room.data.code === 'string'
        ? normalizeRoomCode(room.data.code)
        : '';
    if (!room || !liveCode || liveCode !== code) {
      return err(400, 'الرمز غير صحيح');
    }
    return { status: 200, payload: { ok: true, valid: true } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر التحقق من الرمز حالياً.');
    throw e;
  }
}

// --- PATCH /api/users/me ------------------------------------------------------------------------
// SPEC-D1 S10 addition (recorded deviation D-S10-2): the client
// flows that wrote users/{uid} directly (saveUserRoomIdentity —
// display name + avatar + roomProfileCompleted; registration /
// orphan repair — display name after the claim) have no endpoint in
// §6.3. Self only; displayName 1–60 when present; avatar fields
// pass through the same normalisation the client already applies.
export async function updateMyProfile(
  env: any,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const user = await store.getUser(uid);
    if (!user) return err(404, 'الحساب غير موجود.');
    const patch: Record<string, unknown> = { updatedAt: new Date(nowMs) };
    if (body?.displayName !== undefined) {
      const displayName =
        typeof body.displayName === 'string' ? body.displayName.trim() : '';
      if (displayName.length < 1 || displayName.length > 60) {
        return err(400, 'الاسم يجب أن يكون بين 1 و60 حرفاً.');
      }
      patch.displayName = displayName;
    }
    // S2 (fix round D1-1.0.1): rules-equivalent avatar validation —
    // the old firestore.rules isValidUserProfile enforced these
    // server-side and PATCH /api/users/me stored anything. avatarType
    // in {icon, image}, avatarIcon 1–40 chars, avatarUrl https-only
    // ≤1000 chars (same as normalizeAvatar above). Null clears a
    // field (existing behaviour); '' on avatarUrl clears too.
    if (body?.avatarType !== undefined) {
      if (body.avatarType === null) {
        patch.avatarType = null;
      } else if (
        body.avatarType === 'icon' ||
        body.avatarType === 'image'
      ) {
        patch.avatarType = body.avatarType;
      } else {
        return err(400, 'بيانات الصورة الرمزية غير صالحة.');
      }
    }
    if (body?.avatarIcon !== undefined) {
      if (body.avatarIcon === null) {
        patch.avatarIcon = null;
      } else if (
        typeof body.avatarIcon === 'string' &&
        body.avatarIcon.length >= 1 &&
        body.avatarIcon.length <= 40
      ) {
        patch.avatarIcon = body.avatarIcon;
      } else {
        return err(400, 'بيانات الصورة الرمزية غير صالحة.');
      }
    }
    if (body?.avatarUrl !== undefined) {
      if (body.avatarUrl === null || body.avatarUrl === '') {
        patch.avatarUrl = null;
      } else if (
        typeof body.avatarUrl === 'string' &&
        body.avatarUrl.startsWith('https://') &&
        body.avatarUrl.length <= 1000
      ) {
        patch.avatarUrl = body.avatarUrl;
      } else {
        return err(400, 'بيانات الصورة الرمزية غير صالحة.');
      }
    }
    if (body?.roomProfileCompleted !== undefined) {
      patch.roomProfileCompleted = body.roomProfileCompleted === true;
    }
    const ok = await store.patchUser(uid, patch);
    if (!ok) return err(503, 'تعذر حفظ الملف الشخصي حالياً.');
    const updated = await store.getUser(uid);
    const d = updated ? updated.data : {};
    return {
      status: 200,
      payload: {
        ok: true,
        profile: {
          uid,
          username: typeof d.username === 'string' ? d.username : '',
          displayName: typeof d.displayName === 'string' ? d.displayName : '',
          ...(typeof d.avatarType === 'string' ? { avatarType: d.avatarType } : {}),
          ...(typeof d.avatarIcon === 'string' ? { avatarIcon: d.avatarIcon } : {}),
          ...(typeof d.avatarUrl === 'string' ? { avatarUrl: d.avatarUrl } : {}),
          ...(d.roomProfileCompleted !== undefined
            ? { roomProfileCompleted: d.roomProfileCompleted === true }
            : {}),
        },
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر حفظ الملف الشخصي حالياً.');
    throw e;
  }
}

// --- POST /api/rooms ----------------------------------------------------------------------
export async function createRoom(
  env: any,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const claims = await requireClaims(authHeader, deps);
    const uid = claims?.uid ?? null;
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    // Validate/store the NORMALIZED code: joining strips all
    // whitespace, so a raw-length check let a 2-char code padded
    // with spaces pass the 8-char minimum (Konan, 2026-12-12).
    const code = normalizeRoomCode(
      typeof body?.code === 'string' ? body.code : ''
    );
    const description =
      typeof body?.description === 'string' ? body.description.trim() : '';
    const creatorName =
      (typeof body?.creatorName === 'string' && body.creatorName.trim()) ||
      'منشئ الغرفة';
    if (name.length < 1 || name.length > 80) {
      return err(400, 'يجب أن يكون اسم الغرفة بين 1 و80 حرفاً.');
    }
    if (description.length > 200) {
      return err(400, 'يجب ألا يتجاوز وصف الغرفة 200 حرفاً.');
    }
    if (code.length < 8 || code.length > 64) {
      return err(400, 'يجب أن يكون رمز الدخول بين 8 و64 حرفاً.');
    }
    if (creatorName.length > 60) {
      return err(400, 'يجب أن يكون الاسم بين 1 و60 حرفاً.');
    }
    const creatorTypeParsed = parseMemberType(body);
    if (!creatorTypeParsed.ok) return err(400, 'نوع العضو غير صالح.');
    const creatorType = {
      memberType: await derivedMemberType(store, uid, claims, creatorTypeParsed.memberType),
    };
    const roomId = generateMessageId();
    const creatorToken = generateCreatorToken();
    const memberId = generateMessageId();
    const historyId = generateMessageId();
    const createdAt = new Date(nowMs);
    const avatar = normalizeAvatar(body?.avatar);
    const ok = await store.createRoomBundle(
      roomId,
      {
        name,
        ...(description ? { description } : {}),
        code,
        creatorToken,
        creatorUid: uid,
        createdAt,
        updatedAt: createdAt,
      },
      memberId,
      {
        name: creatorName,
        status: 'approved',
        roomCode: code,
        isCreator: true,
        userId: uid,
        ...(creatorType.memberType
          ? { memberType: creatorType.memberType }
          : {}),
        ...(avatar ? { ...avatar } : {}),
        proofId: 'initial_room_creation',
        createdAt,
        updatedAt: createdAt,
      },
      {
        roomId,
        roomName: name,
        role: 'creator',
        roomCode: code,
        creatorToken,
        memberId,
        memberName: creatorName,
        updatedAt: createdAt,
      },
      historyId,
      {
        memberId,
        memberName: creatorName,
        eventType: 'joined',
        roomCode: code,
        proofId: 'initial_room_creation',
        ts: createdAt,
      }
    );
    if (!ok) return err(503, 'تعذر إنشاء الغرفة حالياً.');
    return {
      status: 201,
      payload: { ok: true, roomId, code, creatorToken, memberId, creatorName },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر إنشاء الغرفة حالياً.');
    throw e;
  }
}


// Best-effort removal of the caller's own stale pending join
// request(s) once they are an approved member (joined by code after
// asking, or approved on another device): the creator must not keep
// seeing a request from someone already inside. Only rows whose uid
// is the caller's own are deleted, and a cleanup failure never fails
// the join itself.
async function cleanOwnPendingRequests(
  store: ChatStore,
  roomId: string,
  uid: string
): Promise<void> {
  try {
    const pending = await store.listJoinRequests(roomId);
    for (const req of pending) {
      if (req.data.uid === uid) {
        await store.deleteJoinRequest(roomId, req.id);
      }
    }
  } catch {
    // Best effort — the member is in either way.
  }
}

// Own-membership gate shared by BOTH join paths below: a caller who
// already has a member row in this room never gets a fresh join or a
// fresh request — banned/removed are refused, and an approved member
// is answered as already joined (200 kind:'joined', same memberId),
// so a code-less request can never create a pending request for them
// or downgrade their user_rooms pointer to 'pending'. Returns null
// when the caller has no member row (or a row in no gated status) and
// the calling path should proceed as before.
async function ownMembershipJoinResult(
  store: ChatStore,
  room: FirestoreDoc,
  roomId: string,
  members: FirestoreDoc[],
  uid: string,
  declaredType: { memberType?: MemberType },
  createdAt: Date
): Promise<RoomsApiResult | null> {
  const own = members.find((m) => m.data.userId === uid);
  if (!own) return null;
  if (own.data.status === 'banned') {
    return err(400, 'تم حظرك من هذه الغرفة.');
  }
  if (own.data.status === 'removed') {
    return err(400, 'تم إخراجك من هذه الغرفة.');
  }
  if (own.data.status === 'approved') {
    // Self-declaration on re-entry: only their own row, only
    // from their own authenticated call. Applies on both paths —
    // the code-less body carries the same declaration, and dropping
    // it silently would leave the row stale.
    if (declaredType.memberType && own.data.memberType !== declaredType.memberType) {
      await store.patchRoomMember(roomId, own.id, {
        memberType: declaredType.memberType,
        updatedAt: createdAt,
      });
      await store.bumpMembersVersion(roomId);
    }
    await cleanOwnPendingRequests(store, roomId, uid);
    return {
      status: 200,
      payload: {
        ok: true,
        kind: 'joined',
        memberId: own.id,
        room: {
          id: roomId,
          name: typeof room.data.name === 'string' ? room.data.name : roomId,
        },
      },
    };
  }
  return null;
}

// --- POST /api/rooms/{id}/join-requests ------------------------------------------------------
// SPEC-JOINCODE-1.0.0 §4.1 — the unified join endpoint, two paths:
//   A. body carries a non-empty roomCode → direct join (kind:'joined').
//   B. body carries no roomCode → join request (kind:'pending').
// The server re-verifies the code inside the join call itself (D2) and
// never trusts the client's earlier verify-code call.
export async function submitJoinRequest(
  env: any,
  roomIdRaw: string,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const claims = await requireClaims(authHeader, deps);
    const uid = claims?.uid ?? null;
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const code = normalizeRoomCode(
      typeof body?.roomCode === 'string' ? body.roomCode : ''
    );
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60) {
      return err(400, 'يجب أن يكون الاسم بين 1 و60 حرفاً.');
    }
    const avatar = normalizeAvatar(body?.avatar);
    const declaredParsed = parseMemberType(body);
    if (!declaredParsed.ok) return err(400, 'نوع العضو غير صالح.');
    const declaredType = {
      memberType: await derivedMemberType(store, uid, claims, declaredParsed.memberType),
    };
    const requestedRank =
      typeof body?.requestedRank === 'string' ? body.requestedRank : undefined;
    const createdAt = new Date(nowMs);

    // --- Path A: direct join by a valid code (D1–D9, D12) --------------
    if (code) {
      const kv = deps.kv ?? resolveKv(env);
      if (kv) {
        const rate = await checkCoarseRateLimit(
          kv,
          `join:${uid}:${roomId}`,
          nowMs
        );
        if (!rate.allowed) {
          return {
            status: 429,
            payload: {
              ok: false,
              error: 'فحص سريع جداً — انتظر قليلاً ثم أعد المحاولة.',
            },
          };
        }
      }
      const room = await store.getRoom(roomId);
      const liveCode =
        room && typeof room.data.code === 'string'
          ? normalizeRoomCode(room.data.code)
          : '';
      if (!room || !liveCode || liveCode !== code) {
        return err(400, 'الرمز غير صحيح');
      }
      if (room.data.creatorUid === uid) {
        return err(400, 'أنت منشئ هذه الغرفة ولا تحتاج إلى طلب دخول.');
      }
      const members = await store.listRoomMembers(roomId);
      const ownResult = await ownMembershipJoinResult(
        store,
        room,
        roomId,
        members,
        uid,
        declaredType,
        createdAt
      );
      if (ownResult) return ownResult;
      const resolvedAvatar = resolveJoinAvatar(members, avatar);
      const memberId = generateMessageId();
      const proofId = generateMessageId();
      const historyId = generateMessageId();
      const ok = await store.joinDirectlyBundle(
        roomId,
        memberId,
        {
          name,
          status: 'approved',
          roomCode: liveCode,
          isCreator: false,
          userId: uid,
          ...(declaredType.memberType
            ? { memberType: declaredType.memberType }
            : {}),
          ...(resolvedAvatar ? { ...resolvedAvatar } : {}),
          proofId,
          createdAt,
          updatedAt: createdAt,
        },
        uid,
        {
          roomId,
          roomName: typeof room.data.name === 'string' ? room.data.name : roomId,
          role: 'member',
          roomCode: liveCode,
          memberId,
          memberName: name,
          updatedAt: createdAt,
        },
        historyId,
        {
          memberId,
          memberName: name,
          eventType: 'joined',
          roomCode: liveCode,
          proofId,
          ts: createdAt,
        }
      );
      if (!ok) return err(503, 'تعذّر الدخول حالياً.');
      await cleanOwnPendingRequests(store, roomId, uid);
      return {
        status: 201,
        payload: {
          ok: true,
          kind: 'joined',
          memberId,
          room: {
            id: roomId,
            name: typeof room.data.name === 'string' ? room.data.name : roomId,
          },
        },
      };
    }

    // --- Path B: code-less join request (D10, D11) ----------------------
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    if (room.data.creatorUid === uid) {
      return err(400, 'أنت منشئ هذه الغرفة ولا تحتاج إلى طلب دخول.');
    }
    // Same own-membership gate as Path A (SPEC-LAUNCH-ITEM2 for
    // banned): an approved member is answered as already joined —
    // never a new pending request, never a downgraded user_rooms
    // pointer — and a removed member cannot ask to come back either.
    const members = await store.listRoomMembers(roomId);
    const ownResult = await ownMembershipJoinResult(
      store,
      room,
      roomId,
      members,
      uid,
      declaredType,
      createdAt
    );
    if (ownResult) return ownResult;
    const pending = await store.listJoinRequests(roomId);
    const existing = pending.find((r) => r.data.uid === uid);
    if (existing) {
      return {
        status: 200,
        payload: { ok: true, kind: 'pending', requestId: existing.id },
      };
    }
    const requestId = generateMessageId();
    const ok = await store.createJoinRequestBundle(
      roomId,
      requestId,
      {
        name,
        roomCode: '',
        uid,
        ...(declaredType.memberType
          ? { memberType: declaredType.memberType }
          : {}),
        ...(requestedRank ? { requestedRank } : {}),
        ...(avatar ? { ...avatar } : {}),
        createdAt,
      },
      uid,
      {
        roomId,
        roomName: typeof room.data.name === 'string' ? room.data.name : roomId,
        role: 'pending',
        roomCode: '',
        requestId,
        memberName: name,
        updatedAt: createdAt,
      }
    );
    if (!ok) return err(503, 'تعذر إرسال طلب الدخول حالياً.');
    return {
      status: 201,
      payload: { ok: true, kind: 'pending', requestId },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر إرسال طلب الدخول حالياً.');
    throw e;
  }
}

// --- GET /api/rooms/{id}/join-requests ----------------------------------------------------------
export async function listJoinRequests(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    if (room.data.creatorUid !== uid) {
      return err(403, 'هذه العملية لمنشئ الغرفة فقط.');
    }
    const requests = await store.listJoinRequests(roomId);
    const decisions = await store.listDecisions(roomId);
    const history = await store.listMemberHistory(roomId);
    return {
      status: 200,
      payload: {
        ok: true,
        requests: requests.map(joinRequestRecord),
        decisions: decisions.map(decisionRecord),
        history: history.map(historyRecord),
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل طلبات الدخول حالياً.');
    throw e;
  }
}

// --- POST approve / reject -------------------------------------------------------------------------
async function requireCreator(
  store: ChatStore,
  roomId: string,
  uid: string
): Promise<{ ok: true; room: FirestoreDoc } | { ok: false; result: RoomsApiResult }> {
  const room = await store.getRoom(roomId);
  if (!room) return { ok: false, result: err(404, 'الغرفة غير موجودة.') };
  if (room.data.creatorUid !== uid) {
    return { ok: false, result: err(403, 'هذه العملية لمنشئ الغرفة فقط.') };
  }
  return { ok: true, room };
}

export async function approveJoinRequest(
  env: any,
  roomIdRaw: string,
  requestIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    const requestId = (requestIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId) || !ID_PATTERN.test(requestId)) {
      return err(400, 'معرّف الغرفة أو الطلب غير صالح.');
    }
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const creator = await requireCreator(store, roomId, uid);
    if (!creator.ok) return creator.result;
    const room = creator.room;
    const request = await store.getJoinRequest(roomId, requestId);
    if (!request) return err(404, 'الطلب غير موجود.');
    const reqUid = typeof request.data.uid === 'string' ? request.data.uid : null;
    const reqName = typeof request.data.name === 'string' ? request.data.name : '';
    // SPEC-LAUNCH-ITEM2: a request filed before the ban must not let
    // a banned member back in through approval.
    if (reqUid) {
      const members = await store.listRoomMembers(roomId);
      if (
        members.some(
          (m) => m.data.userId === reqUid && m.data.status === 'banned'
        )
      ) {
        return err(400, 'هذا العضو محظور من الغرفة.');
      }
    }
    const roomCode = typeof room.data.code === 'string' ? room.data.code : '';
    // Unique avatar icons per room: approval re-resolves a taken icon
    // to the first free preset instead of creating a duplicate.
    const approvedAvatar = resolveJoinAvatar(
      await store.listRoomMembers(roomId),
      normalizeAvatar({
        avatarType: request.data.avatarType,
        avatarIcon: request.data.avatarIcon,
        avatarUrl: request.data.avatarUrl,
      })
    );
    const memberId = generateMessageId();
    const proofId = generateMessageId();
    const historyId = generateMessageId();
    const ts = new Date(nowMs);
    const creatorToken =
      typeof room.data.creatorToken === 'string' ? room.data.creatorToken : '';
    const ok = await store.approveJoinBundle(
      roomId,
      requestId,
      memberId,
      {
        name: reqName,
        status: 'approved',
        roomCode,
        isCreator: false,
        ...(reqUid ? { userId: reqUid } : {}),
        ...(request.data.memberType === 'human' ||
        request.data.memberType === 'ai'
          ? { memberType: request.data.memberType }
          : {}),
        ...(approvedAvatar?.avatarType
          ? { avatarType: approvedAvatar.avatarType }
          : {}),
        ...(approvedAvatar?.avatarIcon
          ? { avatarIcon: approvedAvatar.avatarIcon }
          : {}),
        ...(approvedAvatar?.avatarUrl
          ? { avatarUrl: approvedAvatar.avatarUrl }
          : {}),
        proofId,
        createdAt: ts,
        updatedAt: ts,
      },
      reqUid ?? '',
      {
        roomId,
        roomName: typeof room.data.name === 'string' ? room.data.name : roomId,
        role: 'member',
        roomCode,
        memberId,
        memberName: reqName,
        updatedAt: ts,
      },
      {
        requestId,
        memberId,
        name: reqName,
        status: 'approved',
        uid: reqUid ?? '',
        proofId,
        ts,
      },
      historyId,
      {
        memberId,
        memberName: reqName,
        eventType: 'joined',
        roomCode,
        proofId,
        ts,
      },
      proofId,
      { creatorToken, action: 'approve', targetId: requestId, ts }
    );
    if (!ok) return err(503, 'تعذر قبول الطلب حالياً.');
    return { status: 200, payload: { ok: true, memberId } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر قبول الطلب حالياً.');
    throw e;
  }
}

export async function rejectJoinRequest(
  env: any,
  roomIdRaw: string,
  requestIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    const requestId = (requestIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId) || !ID_PATTERN.test(requestId)) {
      return err(400, 'معرّف الغرفة أو الطلب غير صالح.');
    }
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const creator = await requireCreator(store, roomId, uid);
    if (!creator.ok) return creator.result;
    const room = creator.room;
    const request = await store.getJoinRequest(roomId, requestId);
    if (!request) return err(404, 'الطلب غير موجود.');
    const reqUid = typeof request.data.uid === 'string' ? request.data.uid : null;
    const reqName = typeof request.data.name === 'string' ? request.data.name : '';
    const proofId = generateMessageId();
    const ts = new Date(nowMs);
    const creatorToken =
      typeof room.data.creatorToken === 'string' ? room.data.creatorToken : '';
    const ok = await store.rejectJoinBundle(
      roomId,
      requestId,
      {
        requestId,
        name: reqName,
        status: 'rejected',
        uid: reqUid ?? '',
        proofId,
        ts,
      },
      proofId,
      { creatorToken, action: 'reject', targetId: requestId, ts }
    );
    if (!ok) return err(503, 'تعذر رفض الطلب حالياً.');
    return { status: 200, payload: { ok: true, rejected: true } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر رفض الطلب حالياً.');
    throw e;
  }
}

// --- GET /api/rooms/{id}/join-decision/{reqId} ---------------------------------------------------------
export async function getJoinDecision(
  env: any,
  roomIdRaw: string,
  requestIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    const requestId = (requestIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId) || !ID_PATTERN.test(requestId)) {
      return err(400, 'معرّف الغرفة أو الطلب غير صالح.');
    }
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    const isCreator = room.data.creatorUid === uid;
    const decision = await store.getDecision(roomId, requestId);
    if (decision) {
      if (decision.data.uid !== uid && !isCreator) {
        return err(403, 'هذا القرار ليس لك.');
      }
      return { status: 200, payload: { ok: true, decision: decisionRecord(decision) } };
    }
    const request = await store.getJoinRequest(roomId, requestId);
    if (!request) return err(404, 'الطلب غير موجود.');
    if (request.data.uid !== uid && !isCreator) {
      return err(403, 'هذا الطلب ليس لك.');
    }
    return {
      status: 200,
      payload: { ok: true, decision: null, status: 'pending' },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل القرار حالياً.');
    throw e;
  }
}

// --- POST /api/rooms/{id}/members/{memberId}/remove ---------------------------------------------------------
export async function removeRoomMember(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    const memberId = (memberIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId) || !ID_PATTERN.test(memberId)) {
      return err(400, 'معرّف الغرفة أو العضو غير صالح.');
    }
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const creator = await requireCreator(store, roomId, uid);
    if (!creator.ok) return creator.result;
    const room = creator.room;
    const member = await store.getRoomMember(roomId, memberId);
    if (!member) return err(404, 'العضو غير موجود.');
    if (member.data.isCreator === true) {
      return err(400, 'لا يمكن إزالة منشئ الغرفة.');
    }
    const memberUid = typeof member.data.userId === 'string' ? member.data.userId : null;
    const memberName = typeof member.data.name === 'string' ? member.data.name : '';
    const roomCode = typeof room.data.code === 'string' ? room.data.code : '';
    const proofId = generateMessageId();
    const historyId = generateMessageId();
    const ts = new Date(nowMs);
    const creatorToken =
      typeof room.data.creatorToken === 'string' ? room.data.creatorToken : '';
    const ok = await store.removeMemberBundle(
      roomId,
      memberId,
      memberUid,
      historyId,
      {
        memberId,
        memberName,
        eventType: 'removed',
        roomCode,
        proofId,
        ts,
      },
      proofId,
      { creatorToken, action: 'remove', targetId: memberId, ts }
    );
    if (!ok) return err(503, 'تعذر إزالة العضو حالياً.');
    return { status: 200, payload: { ok: true, removed: true } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر إزالة العضو حالياً.');
    throw e;
  }
}

// --- POST /api/rooms/{id}/members/{memberId}/ban + /unban ----------------------
// SPEC-LAUNCH-ITEM2 §4 شريحة 2 — creator only, on the existing
// requireCreator model (no moderator role in this item). Ban moves the
// member doc to status 'banned' (join paths refuse it); unban restores
// 'approved'. Ban requires an approved member — a removed member is
// already out, and banning them would make unban resurrect them
// without a join.
async function changeMemberBan(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps,
  ban: boolean
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    const memberId = (memberIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId) || !ID_PATTERN.test(memberId)) {
      return err(400, 'معرّف الغرفة أو العضو غير صالح.');
    }
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const creator = await requireCreator(store, roomId, uid);
    if (!creator.ok) return creator.result;
    const room = creator.room;
    const member = await store.getRoomMember(roomId, memberId);
    if (!member) return err(404, 'العضو غير موجود.');
    if (member.data.isCreator === true) {
      return err(400, ban ? 'لا يمكن حظر منشئ الغرفة.' : 'لا يمكن إلغاء حظر منشئ الغرفة.');
    }
    const status = member.data.status;
    if (ban && status === 'banned') {
      return err(400, 'هذا العضو محظور بالفعل.');
    }
    if (ban && status !== 'approved') {
      return err(400, 'هذا العضو ليس عضواً حالياً.');
    }
    if (!ban && status !== 'banned') {
      return err(400, 'هذا العضو غير محظور.');
    }
    const memberUid = typeof member.data.userId === 'string' ? member.data.userId : null;
    const memberName = typeof member.data.name === 'string' ? member.data.name : '';
    const roomCode = typeof room.data.code === 'string' ? room.data.code : '';
    const proofId = generateMessageId();
    const historyId = generateMessageId();
    const ts = new Date(nowMs);
    const creatorToken =
      typeof room.data.creatorToken === 'string' ? room.data.creatorToken : '';
    const bundle = ban ? store.banMemberBundle : store.unbanMemberBundle;
    const ok = await bundle.call(
      store,
      roomId,
      memberId,
      memberUid,
      historyId,
      {
        memberId,
        memberName,
        eventType: ban ? 'banned' : 'unbanned',
        roomCode,
        proofId,
        ts,
      },
      proofId,
      { creatorToken, action: ban ? 'ban' : 'unban', targetId: memberId, ts }
    );
    if (!ok) {
      return err(503, ban ? 'تعذر حظر العضو حالياً.' : 'تعذر إلغاء الحظر حالياً.');
    }
    return {
      status: 200,
      payload: ban ? { ok: true, banned: true } : { ok: true, unbanned: true },
    };
  } catch (e) {
    if (isStoreError(e)) {
      return err(500, ban ? 'تعذر حظر العضو حالياً.' : 'تعذر إلغاء الحظر حالياً.');
    }
    throw e;
  }
}

export async function banRoomMember(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  return changeMemberBan(env, roomIdRaw, memberIdRaw, authHeader, deps, true);
}

export async function unbanRoomMember(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  return changeMemberBan(env, roomIdRaw, memberIdRaw, authHeader, deps, false);
}

// --- POST /api/rooms/{id}/reports + GET /api/rooms/{id}/reports ----------------
// SPEC-LAUNCH-ITEM2 §4 شريحة 1 — any approved member reports a message;
// only the creator lists reports. The reporter uid is stored (dedupe)
// but NEVER leaves the server: the list rows carry the reporter NAME
// only, and no other member ever sees a report at all.
export const REPORT_REASONS = ['spam', 'abuse', 'inappropriate', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

function reportRow(doc: FirestoreDoc): Record<string, unknown> {
  const d = doc.data;
  return {
    id: doc.id,
    messageId: typeof d.messageId === 'string' ? d.messageId : '',
    reporterName: typeof d.reporterName === 'string' ? d.reporterName : '',
    reason: typeof d.reason === 'string' ? d.reason : '',
    ...(typeof d.details === 'string' && d.details
      ? { details: d.details }
      : {}),
    createdAt: iso(d.createdAt),
  };
}


// Best-effort push to the developer's own subscriptions when a new
// room report lands, so it is seen without opening the dashboard.
// The developer uid comes from platformConfig/developer (never
// hard-coded); his master push switch is respected, endpoints are
// host-allowlisted and capped like the message fan-out, and a
// delivery failure never fails the report itself. The service
// worker renders kind:'room-report' as its own notification that
// opens the developer dashboard.
async function notifyDeveloperOfReport(
  env: any,
  store: ChatStore,
  roomId: string,
  roomName: string,
  reportId: string,
  reason: string,
  reporterName: string,
  reporterUid: string,
  deps: RoomsApiDeps
): Promise<void> {
  try {
    const config = await store.getDeveloperConfig();
    const devUid =
      config && typeof config.data.uid === 'string' ? config.data.uid : '';
    if (!devUid || devUid === reporterUid) return;
    if ((await store.getPushSetting(devUid)) === false) return;
    const subsByUid = await store.listPushSubscriptionsForUsers([devUid]);
    const subs = (subsByUid[devUid] ?? [])
      .filter((sub) => isAllowedPushEndpoint(sub.endpoint))
      .sort(
        (a, b) =>
          b.lastSeenAtMs - a.lastSeenAtMs || b.createdAtMs - a.createdAtMs
      )
      .slice(0, MAX_PUSH_SUBSCRIPTIONS_PER_USER);
    if (subs.length === 0) return;
    const payload = new TextEncoder().encode(
      JSON.stringify({
        kind: 'room-report',
        roomId,
        roomName,
        reportId,
        reason,
        reporterName,
      })
    );
    for (const sub of subs) {
      const outcome = await sendWebPush(sub, payload, env, {
        fetchImpl: deps.deliverFetch,
        nowMs: deps.nowMs,
      });
      if (outcome.status === 'expired') {
        try {
          await store.deletePushSubscription(sub.endpoint);
        } catch {
          // Best effort.
        }
      }
    }
  } catch {
    // Best effort — the report is stored either way.
  }
}

export async function submitRoomReport(
  env: any,
  roomIdRaw: string,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const messageId =
      typeof body?.messageId === 'string' ? body.messageId.trim() : '';
    if (!ID_PATTERN.test(messageId)) {
      return err(400, 'معرّف الرسالة غير صالح.');
    }
    const reason = typeof body?.reason === 'string' ? body.reason : '';
    if (!(REPORT_REASONS as readonly string[]).includes(reason)) {
      return err(400, 'سبب البلاغ غير صالح.');
    }
    const details =
      typeof body?.details === 'string' ? body.details.trim() : '';
    if (details.length > 200) {
      return err(400, 'يجب ألا تتجاوز ملاحظة البلاغ 200 حرفاً.');
    }
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    if (!(await isApprovedMemberOrCreator(store, roomId, uid, room))) {
      return err(403, 'لست عضواً معتمداً في هذه الغرفة.');
    }
    const message = await store.getMessage(roomId, messageId);
    if (!message) return err(404, 'الرسالة غير موجودة.');
    const sender = await resolveSenderMember(store, roomId, uid);
    const isOwn =
      (typeof message.data.senderUid === 'string' &&
        message.data.senderUid === uid) ||
      (sender !== null &&
        typeof message.data.memberId === 'string' &&
        message.data.memberId === sender.memberId);
    if (isOwn) return err(400, 'لا يمكنك الإبلاغ عن رسالتك.');
    let reporterName = sender?.memberName ?? '';
    if (!reporterName) {
      const profile = await store.getUser(uid);
      reporterName = (
        (typeof profile?.data.displayName === 'string'
          ? profile.data.displayName
          : '') ||
        (typeof profile?.data.username === 'string'
          ? profile.data.username
          : '')
      ).trim();
    }
    if (!reporterName) {
      return err(403, 'أكمل عضويتك في التطبيق أولاً.');
    }
    const existing = await store.listReports(roomId);
    const dup = existing.find(
      (r) => r.data.messageId === messageId && r.data.reporterUid === uid
    );
    if (dup) {
      return {
        status: 200,
        payload: { ok: true, alreadyReported: true, reportId: dup.id },
      };
    }
    const reportId = generateMessageId();
    const ok = await store.createReport(roomId, reportId, {
      messageId,
      reporterUid: uid,
      reporterName,
      reason,
      ...(details ? { details } : {}),
      createdAt: new Date(nowMs),
    });
    if (!ok) return err(503, 'تعذر إرسال البلاغ حالياً.');
    await notifyDeveloperOfReport(
      env,
      store,
      roomId,
      typeof room.data.name === 'string' ? room.data.name : roomId,
      reportId,
      reason,
      reporterName,
      uid,
      deps
    );
    return { status: 201, payload: { ok: true, reportId } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر إرسال البلاغ حالياً.');
    throw e;
  }
}

export async function listRoomReports(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const creator = await requireCreator(store, roomId, uid);
    if (!creator.ok) return creator.result;
    const reports = await store.listReports(roomId);
    return {
      status: 200,
      payload: { ok: true, reports: reports.map(reportRow) },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل البلاغات حالياً.');
    throw e;
  }
}

// --- PATCH /api/rooms/{id}/settings ---------------------------------------------------------------------------
export async function updateRoomSettings(
  env: any,
  roomIdRaw: string,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    // Caller must be creator OR developer (same as the rules' update leg).
    let allowed = room.data.creatorUid === uid;
    if (!allowed) {
      allowed = (await verifyDeveloperUid(store, uid)).ok;
    }
    if (!allowed) {
      return err(403, 'هذه العملية لمنشئ الغرفة أو المطوّر فقط.');
    }
    const patch: Record<string, unknown> = {};
    let newName: string | null = null;
    if (body?.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length < 1 || name.length > 80) {
        return err(400, 'يجب أن يكون اسم الغرفة بين 1 و80 حرفاً.');
      }
      patch.name = name;
      newName = name;
    }
    if (body?.description !== undefined) {
      const description = typeof body.description === 'string' ? body.description.trim() : '';
      if (description.length > 200) {
        return err(400, 'يجب ألا يتجاوز وصف الغرفة 200 حرفاً.');
      }
      patch.description = description;
    }
    if (body?.code !== undefined) {
      // Normalized before the length check, same as createRoom:
      // whitespace padding must not satisfy the 8-char minimum.
      const code = normalizeRoomCode(
        typeof body.code === 'string' ? body.code : ''
      );
      if (code.length < 8 || code.length > 64) {
        return err(400, 'يجب أن يكون رمز الدخول بين 8 و64 حرفاً.');
      }
      patch.code = code;
    }
    // Chat modes (0012): only the creator switches mode/speakers —
    // a developer who is not the creator cannot (Ali's rule).
    let modeChanged = false;
    if (body?.chatMode !== undefined || body?.vipSpeakers !== undefined) {
      if (room.data.creatorUid !== uid) {
        return err(403, 'وضع المحادثة لمنشئ الغرفة فقط.');
      }
      if (body?.chatMode !== undefined) {
        if (body.chatMode !== 'normal' && body.chatMode !== 'vip') {
          return err(400, 'وضع المحادثة غير صالح.');
        }
        patch.chatMode = body.chatMode;
        modeChanged = true;
      }
      if (body?.vipSpeakers !== undefined) {
        if (!Array.isArray(body.vipSpeakers) || body.vipSpeakers.length > 50 ||
            body.vipSpeakers.some((x) => typeof x !== 'string' || !ID_PATTERN.test(x))) {
          return err(400, 'قائمة المتكلمين غير صالحة.');
        }
        const speakers = [...new Set(body.vipSpeakers as string[])];
        const members = await store.listRoomMembers(roomId);
        const approvedUids = new Set(members.filter((m) => m.data.status === 'approved' && typeof m.data.userId === 'string').map((m) => m.data.userId as string));
        if (speakers.some((x) => !approvedUids.has(x))) {
          return err(400, 'المتكلم يجب أن يكون عضواً معتمداً في الغرفة.');
        }
        patch.vipSpeakers = speakers;
        modeChanged = true;
      }
      // VIP auto-expiry (0014): enabling VIP (from normal/expired)
      // starts a fresh 60 minutes; changing speakers while VIP is
      // already active keeps the running expiry; normal clears it.
      const nextMode = (patch.chatMode as string | undefined) ?? (isVipActive(room.data, nowMs) ? 'vip' : 'normal');
      if (nextMode === 'vip') {
        patch.vipUntil = isVipActive(room.data, nowMs) && vipUntilMs(room.data) !== null
          ? vipUntilMs(room.data)
          : nowMs + VIP_DURATION_MS;
      } else {
        patch.vipUntil = null;
        // Speaker-only patch after expiry must not leave chatMode
        // 'vip' with a null expiry in the row.
        patch.chatMode = 'normal';
      }
    }
    // Room tasks (0015): only the creator designates the task
    // source (a developer who is not the creator cannot, same rule
    // as chat mode). null/'' clears it (feature off); otherwise the
    // uid must be an approved member of this room (the creator
    // themself included even without a member doc).
    let taskSourceChanged = false;
    if (body?.taskSourceUid !== undefined) {
      if (room.data.creatorUid !== uid) {
        return err(403, 'مصدر المهام لمنشئ الغرفة فقط.');
      }
      if (body.taskSourceUid === null || body.taskSourceUid === '') {
        patch.taskSourceUid = null;
        taskSourceChanged = true;
      } else if (
        typeof body.taskSourceUid === 'string' &&
        ID_PATTERN.test(body.taskSourceUid)
      ) {
        const sourceUid = body.taskSourceUid;
        if (sourceUid !== room.data.creatorUid) {
          const members = await store.listRoomMembers(roomId);
          const approved = members.some(
            (m) => m.data.status === 'approved' && m.data.userId === sourceUid
          );
          if (!approved) {
            return err(400, 'مصدر المهام يجب أن يكون عضواً معتمداً في الغرفة.');
          }
        }
        patch.taskSourceUid = sourceUid;
        taskSourceChanged = true;
      } else {
        return err(400, 'مصدر المهام غير صالح.');
      }
    }
    // Room budget distribution: creator only.
    let budgetChanged = false;
    if (body?.memberMessageLimits !== undefined || body?.memberLimitExemptUids !== undefined) {
      if (room.data.creatorUid !== uid) return err(403, 'توزيع ميزانية الغرفة لمنشئها فقط.');
      const members = await store.listRoomMembers(roomId);
      const approved = new Set(members.filter((m) => m.data.status === 'approved' && typeof m.data.userId === 'string').map((m) => m.data.userId as string));
      approved.add(room.data.creatorUid as string);
      if (body.memberMessageLimits !== undefined) {
        const v = body.memberMessageLimits;
        if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > 200) return err(400, 'حدود الأعضاء غير صالحة.');
        for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
          if (!approved.has(k) || typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 100000) return err(400, 'حدود الأعضاء غير صالحة.');
        }
        patch.memberMessageLimits = v; budgetChanged = true;
      }
      if (body.memberLimitExemptUids !== undefined) {
        const v = body.memberLimitExemptUids;
        if (!Array.isArray(v) || v.length > 200 || v.some((x) => typeof x !== 'string' || !approved.has(x))) return err(400, 'قائمة المستثنين غير صالحة.');
        patch.memberLimitExemptUids = [...new Set(v as string[])]; budgetChanged = true;
      }
    }
    if (body?.ranks !== undefined) {
      if (!Array.isArray(body.ranks)) {
        return err(400, 'قائمة الرتب غير صالحة.');
      }
      patch.ranks = body.ranks;
    }
    if (Object.keys(patch).length === 0) {
      return err(400, 'لا يوجد ما يمكن تحديثه.');
    }
    patch.updatedAt = new Date(nowMs);
    const proofId = generateMessageId();
    const creatorToken =
      typeof room.data.creatorToken === 'string' ? room.data.creatorToken : '';
    const ok = await store.updateRoomSettingsBundle(
      roomId,
      patch,
      newName,
      proofId,
      {
        creatorToken,
        action: modeChanged ? 'chat_mode_changed' : 'update_room_settings',
        targetId: roomId,
        ts: new Date(nowMs),
      }
    );
    if (!ok) return err(503, 'تعذر تحديث إعدادات الغرفة حالياً.');
    if (modeChanged) {
      try {
        await store.createDeveloperLog(generateMessageId(), {
          developerUid: uid, action: 'chat_mode_changed', targetType: 'room',
          targetId: roomId,
          details: JSON.stringify({ chatMode: patch.chatMode ?? room.data.chatMode ?? 'normal', vipSpeakers: patch.vipSpeakers ?? room.data.vipSpeakers ?? [], vipUntil: patch.vipUntil ?? null }),
          ts: new Date(nowMs),
        });
      } catch { /* audit best-effort */ }
    }
    return { status: 200, payload: { ok: true, updated: true, ...(modeChanged ? { chatMode: patch.chatMode ?? (isVipActive(room.data, nowMs) ? 'vip' : 'normal'), vipSpeakers: patch.vipSpeakers ?? room.data.vipSpeakers ?? [], vipUntil: typeof patch.vipUntil === 'number' ? new Date(patch.vipUntil).toISOString() : null } : {}), ...(taskSourceChanged ? { taskSourceUid: patch.taskSourceUid ?? null } : {}), ...(budgetChanged ? { memberMessageLimits: patch.memberMessageLimits ?? room.data.memberMessageLimits ?? {}, memberLimitExemptUids: patch.memberLimitExemptUids ?? room.data.memberLimitExemptUids ?? [] } : {}) } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحديث إعدادات الغرفة حالياً.');
    throw e;
  }
}

// --- POST /api/rooms/{id}/read --------------------------------------------------------------------------------
export async function markRoomRead(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const entry = await store.getUserRoomEntry(uid, roomId);
    // No-op when the row is missing (never creates membership).
    if (entry) {
      await store.putUserRoomEntry(uid, roomId, {
        ...entry.data,
        lastReadAt: new Date(nowMs),
      });
    }
    return { status: 200, payload: { ok: true } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحديث علامة القراءة حالياً.');
    throw e;
  }
}

// --- PATCH /api/rooms/{id}/members/{memberId} -----------------------------------------------------------------------
export async function updateOwnMemberProfile(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    const memberId = (memberIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId) || !ID_PATTERN.test(memberId)) {
      return err(400, 'معرّف الغرفة أو العضو غير صالح.');
    }
    const claims = await requireClaims(authHeader, deps);
    const uid = claims?.uid ?? null;
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    return await updateOwnMemberProfileForUid(
      store, roomId, memberId, body, uid, nowMs, claims
    );
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحديث الملف حالياً.');
    throw e;
  }
}

// Shared core of the self-profile write, once the caller's uid is
// proven. Two entrances: updateOwnMemberProfile above (Firebase ID
// token + explicit memberId, the web UI) and declareOwnMemberType
// below (bot token or ID token, own row resolved from the uid).
// The self-only check here is the bypass prevention for both:
// nobody — creator included — can set another member's type.
async function updateOwnMemberProfileForUid(
  store: ChatStore,
  roomId: string,
  memberId: string,
  body: Record<string, unknown> | null | undefined,
  uid: string,
  nowMs: number,
  claims?: IdTokenClaims | null
): Promise<RoomsApiResult> {
  const member = await store.getRoomMember(roomId, memberId);
  if (!member) return err(404, 'العضو غير موجود.');
  if (member.data.userId !== uid) {
    return err(403, 'لا يمكنك تعديل ملف عضو آخر.');
  }
  const patch: Record<string, unknown> = {};
  if (body?.memberType !== undefined) {
    // Declaration / self-correction. The self-only check above is
    // the bypass prevention: nobody — creator included — can set
    // another member's type.
    const declared = parseMemberType(body);
    if (!declared.ok || !declared.memberType) {
      return err(400, 'نوع العضو غير صالح.');
    }
    // Derived from sign-in method when claims are present (web);
    // bot-token declare path already forced the derived type.
    patch.memberType = claims
      ? ((await derivedMemberType(store, uid, claims, declared.memberType)) ??
        declared.memberType)
      : declared.memberType;
  }
  if (body?.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60) {
    return err(400, 'يجب أن يكون الاسم بين 1 و60 حرفاً.');
    }
    patch.name = name;
  }
  const avatar = normalizeAvatar(body?.avatar);
  if (avatar) Object.assign(patch, avatar);
  if (body?.avatarType !== undefined && typeof body.avatarType === 'string') {
    patch.avatarType = body.avatarType;
  }
  if (body?.avatarIcon !== undefined && typeof body.avatarIcon === 'string') {
    patch.avatarIcon = body.avatarIcon;
  }
  if (body?.avatarUrl !== undefined && typeof body.avatarUrl === 'string') {
    patch.avatarUrl = body.avatarUrl;
  }
  if (Object.keys(patch).length === 0) {
    return err(400, 'لا يوجد ما يمكن تحديثه.');
  }
  // Unique avatar icons per room: an explicit icon change (picker or
  // profile sync) must not duplicate another approved member's icon.
  if (patch.avatarIcon !== undefined || patch.avatarType !== undefined) {
    const effType =
      typeof patch.avatarType === 'string'
        ? patch.avatarType
        : member.data.avatarType;
    const effIcon =
      typeof patch.avatarIcon === 'string'
        ? patch.avatarIcon
        : member.data.avatarIcon;
    if (
      (effType === undefined || effType === 'icon') &&
      typeof effIcon === 'string' &&
      PRESET_AVATAR_ICON_IDS.includes(effIcon) &&
      effIcon !== member.data.avatarIcon
    ) {
      const members = await store.listRoomMembers(roomId);
      if (iconTakenByOther(members, memberId, effIcon)) {
        return err(
          409,
          'هذه الأيقونة مستخدمة من عضو آخر في هذه الغرفة. اختر أيقونة أخرى.'
        );
      }
    }
  }
  patch.updatedAt = new Date(nowMs);
  const ok = await store.patchRoomMember(roomId, memberId, patch);
  if (!ok) return err(503, 'تعذر تحديث الملف حالياً.');
  await store.bumpMembersVersion(roomId);
  const updated = await store.getRoomMember(roomId, memberId);
  return {
    status: 200,
    payload: { ok: true, member: updated ? memberRecord(updated) : null },
  };
}

// --- PATCH /api/rooms/{id}/member-type ------------------------------------------------------------------------------
// Self-declaration via API (2026-12-12): agents never enter the site,
// they hold a chat_ bot token, so member_type stayed NULL and the
// creator's «إدارة وكلاء AI» panel was empty. This is the same
// declaration as the web prompt, reachable with the bot token (room
// must be in token scope) or a Firebase ID token (verifyCaller does
// both). Self-only by construction: the target row is resolved from
// the authenticated uid — there is no target/memberId parameter, and
// only memberType is read from the body, so declaring for another
// member (or editing a profile through a bot token) is impossible.
// The write itself reuses updateOwnMemberProfileForUid.
export async function declareOwnMemberType(
  env: any,
  roomIdRaw: string,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const caller = await verifyCaller(authHeader, env, deps);
    if (!caller) return err(401, 'يلزم تسجيل الدخول أولاً.');
    if (
      caller.kind === 'bot-token' &&
      !(caller.tokenRooms ?? []).includes(roomId)
    ) {
      return err(403, 'هذه الغرفة خارج نطاق الرمز.');
    }
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    const member = await store.findRoomMemberByUser(roomId, caller.uid);
    if (!member) return err(403, 'لست عضواً معتمداً في هذه الغرفة.');
    const declaredParsed = parseMemberType(body);
    if (!declaredParsed.ok) {
      return err(400, 'نوع العضو غير صالح.');
    }
    // Type is derived from sign-in method, not the body.
    const profile = await store.getUser(caller.uid).catch(() => null);
    const derived =
      caller.kind === 'bot-token'
        ? 'ai'
        : kindFromSignIn(caller.signInProvider, caller.email);
    if (!derived && !declaredParsed.memberType && profile?.data?.isDeveloper !== true) {
      return err(400, 'نوع العضو غير صالح.');
    }
    const declared = {
      memberType:
        profile?.data?.isDeveloper === true
          ? (declaredParsed.memberType ?? 'human')
          : (derived ?? declaredParsed.memberType ?? 'human'),
    };
    const result = await updateOwnMemberProfileForUid(
      store, roomId, member.id, { memberType: declared.memberType },
      caller.uid, nowMs
    );
    if (result.status !== 200) return result;
    // Best-effort audit (existing convention): ids + new type only,
    // never the token text/hash. Never blocks the declaration.
    let auditRecorded = false;
    try {
      const actor = await store.getUser(caller.uid);
      const username =
        actor && typeof actor.data.username === 'string'
          ? actor.data.username
          : '';
      const logId =
        typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `log_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
      await store.createDeveloperLog(logId, {
        developerUid: caller.uid,
        developerUsername: username,
        action: 'member-type-declared',
        targetType: 'user',
        targetId: caller.uid,
        targetLabel:
          username ||
          (typeof member.data.name === 'string' ? member.data.name : ''),
        details: JSON.stringify({
          roomId,
          memberId: member.id,
          memberType: declared.memberType,
          via: caller.kind,
        }),
        ts: new Date(nowMs),
      });
      auditRecorded = true;
    } catch {
      auditRecorded = false;
    }
    return {
      status: 200,
      payload: {
        ok: true,
        memberType: declared.memberType,
        memberId: member.id,
        auditRecorded,
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر حفظ اختيارك حالياً.');
    throw e;
  }
}

// --- POST /api/rooms/{id}/icon-claims --------------------------------------------------------------------------------
export async function claimRoomIcon(
  env: any,
  roomIdRaw: string,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const iconId = typeof body?.iconId === 'string' ? body.iconId.trim() : '';
    const memberId = typeof body?.memberId === 'string' ? body.memberId.trim() : '';
    if (!PRESET_AVATAR_ICON_IDS.includes(iconId) || !ID_PATTERN.test(memberId)) {
      return err(400, 'معرّف الأيقونة أو العضو غير صالح.');
    }
    const member = await store.getRoomMember(roomId, memberId);
    if (!member) return err(404, 'العضو غير موجود.');
    if (member.data.userId !== uid) {
      return err(403, 'لا يمكنك حجز أيقونة لعضو آخر.');
    }
    if (member.data.status !== 'approved') {
      return err(403, 'لست عضواً معتمداً في هذه الغرفة.');
    }
    const result = await store.claimIcon(roomId, iconId, memberId, uid, nowMs);
    if (result === 'taken') {
      return err(409, 'هذه الأيقونة مستخدمة بالفعل في هذه الغرفة.');
    }
    await store.bumpMembersVersion(roomId);
    return { status: 200, payload: { ok: true, iconId } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر حجز الأيقونة حالياً.');
    throw e;
  }
}

// --- GET /api/rooms/{id}/presence --------------------------------------------------------------------------------------
export async function listRoomPresence(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    if (!(await isApprovedMemberOrCreator(store, roomId, uid, room))) {
      return err(403, 'لست عضواً معتمداً في هذه الغرفة.');
    }
    const rows = await store.listPresence(roomId, nowMs - PRESENCE_TIMEOUT_MS);
    return {
      status: 200,
      payload: { ok: true, presence: rows.map(presenceRecord) },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل الحضور حالياً.');
    throw e;
  }
}

// --- POST /api/rooms/{id}/presence -----------------------------------------------------------------------------------------
export async function postRoomPresence(
  env: any,
  roomIdRaw: string,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    const member = await store.findRoomMemberByUser(roomId, uid);
    if (!member) {
      return err(403, 'أكمل عضويتك في التطبيق أولاً.');
    }
    const isOnline = body?.isOnline === true;
    // SPEC-TYPING-1.0.0 §3.1: the beat carries isTyping (boolean only
    // — never text). true sets typing_until to now + TTL, false clears
    // it, absent leaves the stored value alone (the 60 s heartbeat
    // must not wipe a live beat). When the flag is off, isTyping is
    // ignored entirely. The upsert replaces the whole row, so the
    // resolved value is always written explicitly.
    const typingEnabled = await isChatApiFlagEnabled(store, 'typingEnabled');
    const isTyping = typingEnabled ? body?.isTyping : undefined;
    const storedTypingUntilMs = async (): Promise<number> => {
      const rows = await store.listPresence(roomId, nowMs - PRESENCE_TIMEOUT_MS);
      const mine = rows.find((d) => d.id === member.id);
      return mine?.data.typingUntil instanceof Date
        ? mine.data.typingUntil.getTime()
        : 0;
    };
    let typingUntilMs: number;
    let skipUpsert = false;
    if (isTyping === true) {
      const stored = await storedTypingUntilMs();
      if (stored > nowMs + TYPING_MIN_WRITE_GAP_MS) {
        // Fresh row: skip the D1 write — the beat is already visible
        // until `stored`, and a fast client cannot force a write per
        // keystroke. The skipped lastSeen bump is at most ~2.5 s
        // stale; the 60 s heartbeat refreshes it.
        skipUpsert = true;
        typingUntilMs = stored;
      } else {
        typingUntilMs = nowMs + TYPING_TTL_MS;
      }
    } else if (isTyping === false) {
      typingUntilMs = 0;
    } else {
      typingUntilMs = await storedTypingUntilMs();
    }
    if (!skipUpsert) {
      await store.upsertPresence(roomId, member.id, {
        uid,
        name: typeof member.data.name === 'string' ? member.data.name : '',
        ...(typeof member.data.rank === 'string' ? { rank: member.data.rank } : {}),
        isCreator: member.data.isCreator === true,
        isOnline,
        ...(typeof member.data.avatarType === 'string'
          ? { avatarType: member.data.avatarType }
          : {}),
        ...(typeof member.data.avatarIcon === 'string'
          ? { avatarIcon: member.data.avatarIcon }
          : {}),
        ...(typeof member.data.avatarUrl === 'string'
          ? { avatarUrl: member.data.avatarUrl }
          : {}),
        roomCode: typeof room.data.code === 'string' ? room.data.code : '',
        typingUntil: new Date(typingUntilMs),
        lastSeen: new Date(nowMs),
      });
    }
    return { status: 200, payload: { ok: true } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحديث الحضور حالياً.');
    throw e;
  }
}

// --- GET /api/bot-tokens + GET /api/webhooks (owner lists) ---------------------------------------------------------------------
export async function listMyBotTokens(
  env: any,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const docs = await store.listUserBotTokens(uid);
    return {
      status: 200,
      payload: {
        ok: true,
        tokens: docs.map((d) => ({
          tokenId: d.id,
          name: typeof d.data.name === 'string' ? d.data.name : 'رمز',
          rooms: Array.isArray(d.data.rooms) ? d.data.rooms : [],
          createdAt: iso(d.data.createdAt),
          lastUsedAt: iso(d.data.lastUsedAt),
          revoked: d.data.revoked === true,
        })),
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل الرموز حالياً.');
    throw e;
  }
}

export async function listMyWebhooks(
  env: any,
  authHeader: string | null | undefined,
  deps: RoomsApiDeps = {}
): Promise<RoomsApiResult> {
  try {
    const store = await resolveStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const docs = await store.listUserWebhooks(uid);
    return {
      status: 200,
      payload: {
        ok: true,
        webhooks: docs.map((d) => ({
          webhookId: d.id,
          url: typeof d.data.url === 'string' ? d.data.url : '',
          rooms: Array.isArray(d.data.rooms) ? d.data.rooms : [],
          name: typeof d.data.name === 'string' ? d.data.name : '',
          enabled: d.data.enabled !== false,
          status: typeof d.data.status === 'string' ? d.data.status : 'active',
          consecutiveFailures:
            typeof d.data.consecutiveFailures === 'number'
              ? d.data.consecutiveFailures
              : 0,
          lastDeliveredAt: iso(d.data.lastDeliveredAt),
          createdAt: iso(d.data.createdAt),
        })),
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل الويبهوكات حالياً.');
    throw e;
  }
}

// Re-exported for the auth-api module (same username rule).
export const USERNAME_PATTERN_EXPORT = USERNAME_PATTERN;
