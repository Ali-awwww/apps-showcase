// SPEC-D1-1.0.0 §7 — rooms service on the D1-backed API (no
// Firestore SDK). Every subscribe* is now a polling wrapper over the
// same endpoints (§7.1/§7.2): messages 5 s, version 5 s on the same
// tick, members only when membersVersion changes, presence fetch 30 s,
// heartbeat POST 60 s, creator state 10 s, join decision 5 s while
// pending. Polling pauses when the tab is hidden and backs off
// (doubling, cap 60 s) on 429. The exported names and shapes the
// pages use are unchanged, so RoomPage / JoinRequestsPage /
// RoomSettingsPage / CreateRoomPage / RoomsPage need no rewiring.
import {
  isPresetAvatarIconId,
  normalizeAvatarIdentity,
  type AvatarIdentity,
  type AvatarType,
  type PresetAvatarIconId,
} from '../lib/avatars';
import {
  sanitizeRoomMediaUrl,
  type RoomMediaType,
} from '../lib/media';
import { auth } from '../lib/firebase';
import type { RoomPresenceRecord } from '../lib/presence';
import { upsertUserRoomEntry, type UserRoomRecord } from './auth';
import {
  MAX_MENTIONS_PER_MESSAGE,
  resolveMentions,
  shouldMarkRoomAsRead,
  type MentionCandidate,
} from './mentions';
import { chooseIconForJoin, ensureIconClaim } from './iconClaims';
import {
  apiFetch,
  ApiError,
  createPoller,
  isoToDateOrNull,
  type ApiFetchDeps,
} from './apiClient';
import {
  fetchRoomMessagesPage,
  pollNewRoomMessages,
  type ApiRoomMessage,
  type RoomMessagesApiDeps,
} from './roomMessagesApi';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CREATOR_ROOMS_STORAGE_KEY = 'apps_showcase_creator_rooms_v1';
const VISITOR_SESSIONS_STORAGE_KEY = 'apps_showcase_visitor_sessions_v1';

export function normalizeRoomCode(raw: string): string {
  return String(raw ?? '')
    .replace(/[\u0660-\u0669]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0x0660 + 48)
    )
    .replace(/[\u06F0-\u06F9]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0x06F0 + 48)
    )
    .replace(/\s+/g, '')
    .toUpperCase();
}

export function generateRoomCode(length = 8): string {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let code = '';
  for (let i = 0; i < length; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export function generateCreatorToken(): string {
  return generateRoomCode(24);
}

export const ROOM_CONSTRAINTS = {
  idPattern: /^[a-zA-Z0-9_-]{1,128}$/,
  nameMinLength: 1,
  nameMaxLength: 80,
  descriptionMaxLength: 200,
  // SECFIX-1 FIX-1 (F1 narrowed): custom room codes must be at least 8
  // chars — a 1-char code was creatable. Only creation/editing enforces
  // this; the read path is unchanged, so rooms stored earlier with a
  // shorter code keep working (grandfathered). MESSAGE_CONSTRAINTS.codeMinLength deliberately
  // stays 1: it guards the read path in sendRoomMessage, and raising
  // it would break messaging in those grandfathered rooms.
  codeMinLength: 8,
  codeMaxLength: 64,
} as const;

export const MESSAGE_CONSTRAINTS = {
  senderNameMinLength: 1,
  senderNameMaxLength: 60,
  textMinLength: 0,
  textMaxLength: 2000,
  codeMinLength: 1,
  codeMaxLength: 64,
} as const;

export interface RoomSearchResult {
  id: string;
  name: string;
  description: string | null;
  createdAt: Date | null;
}

export interface CreateRoomInput {
  name: string;
  description?: string;
  code: string;
  creatorName?: string;
  creatorAvatarType?: AvatarType;
  creatorAvatarIcon?: string;
  creatorAvatarUrl?: string;
}

export interface CreateRoomResult {
  roomId: string;
  creatorToken: string;
  creatorMemberId: string;
  creatorName: string;
}

// Member type declaration (2026-12-12): declared by the member
// themself on joining; absent = not declared yet (prompted on entry).
export type MemberType = 'human' | 'ai';

export interface RoomMemberRecord {
  id: string;
  name: string;
  status: 'approved' | 'removed' | 'banned';
  roomCode?: string;
  isCreator: boolean;
  userId?: string;
  memberType?: MemberType;
  avatarType?: AvatarType;
  avatarIcon?: PresetAvatarIconId;
  avatarUrl?: string;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface JoinRequestRecord {
  id: string;
  name: string;
  uid?: string;
  memberType?: MemberType;
  avatarType?: AvatarType;
  avatarIcon?: PresetAvatarIconId;
  avatarUrl?: string;
  createdAt: Date | null;
}

export interface JoinDecisionRecord {
  requestId: string;
  memberId: string | null;
  name: string;
  status: 'approved' | 'rejected';
  uid?: string;
  ts: Date | null;
}

export interface JoinRequestWithDecision {
  request: JoinRequestRecord;
  decision: JoinDecisionRecord | null;
}

export interface MemberHistoryRecord {
  id: string;
  memberId: string;
  memberName: string;
  eventType: 'joined' | 'rank_changed' | 'removed' | 'banned' | 'unbanned';
  ts: Date | null;
}

export interface RoomMessageRecord {
  id: string;
  senderName: string;
  memberId: string | null;
  senderUid?: string;
  senderAvatarType?: AvatarType;
  senderAvatarIcon?: PresetAvatarIconId;
  senderAvatarUrl?: string;
  text: string;
  mediaType?: RoomMediaType;
  mediaUrl?: string;
  mediaThumbUrl?: string;
  // Voice messages: recorded length in seconds (0 < x <= 120) when the
  // API carries it; the bubble falls back to audio metadata otherwise.
  mediaDurationSec?: number;
  // SPEC-ROOMUX R3.1: id of the quoted message (no denormalized quote
  // text/name — the render resolves it from the loaded messages).
  replyToMessageId?: string;
  // SPEC-ROOMUX R3.1: true once the message text was edited.
  edited?: boolean;
  // SPEC-CHATAPI-1.0.0 §9 F3: uids mentioned with @ in this message
  // (max 10, never the sender, approved members only).
  mentions?: string[];
  ts: Date | null;
}

export interface SendMessageInput {
  senderName: string;
  memberId: string;
  senderAvatarType?: AvatarType;
  senderAvatarIcon?: string;
  senderAvatarUrl?: string;
  text?: string;
  mediaType?: RoomMediaType;
  mediaUrl?: string;
  mediaThumbUrl?: string;
  mediaDurationSec?: number;
  // SPEC-ROOMUX R3.1: id of the message this one replies to.
  replyToMessageId?: string;
  // SPEC-CHATAPI-1.0.0 §9 F3: resolved mention uids (validated, max 10).
  // When omitted and mentionCandidates are given, mentions are resolved
  // from the candidates instead.
  mentions?: string[];
  mentionCandidates?: MentionCandidate[];
}

export interface CreatorRoomSession {
  roomId: string;
  roomName: string;
  code: string;
  creatorToken: string;
  creatorMemberId: string;
  creatorName: string;
}

export interface VisitorRoomSession {
  roomId: string;
  code: string;
  requestId?: string;
  memberId?: string;
  memberName?: string;
  status: 'pending' | 'approved' | 'rejected' | 'removed';
}

// Dates leave the API as ISO strings (D2).
const toDateOrNull = isoToDateOrNull;

function assertValidRoomId(roomId: string): string {
  const trimmed = roomId.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(trimmed)) {
    throw new Error('معرّف الغرفة غير صالح.');
  }
  return trimmed;
}

function requireAuthenticatedUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('يلزم تسجيل الدخول أولاً لإتمام هذا الإجراء.');
  }
  return uid;
}

// The client-side "signed in" guard. When the caller injects a token
// getter (tests), that proves the caller — the guard must not demand
// a live Firebase user as well.
function requireAuth(deps?: ApiFetchDeps): void {
  if (deps?.getIdToken) return;
  requireAuthenticatedUid();
}

export function mergeCreatorSessions(
  userRooms: UserRoomRecord[],
  localSessions: CreatorRoomSession[]
): CreatorRoomSession[] {
  const map = new Map<string, CreatorRoomSession>();
  for (const r of userRooms) {
    if (r.role === 'creator' && r.creatorToken) {
      map.set(r.roomId, {
        roomId: r.roomId,
        roomName: r.roomName || r.roomId,
        code: normalizeRoomCode(r.roomCode),
        creatorToken: r.creatorToken,
        creatorMemberId: r.memberId ?? '',
        creatorName: r.memberName || 'منشئ الغرفة',
      });
    }
  }
  for (const local of localSessions) {
    if (!map.has(local.roomId)) {
      map.set(local.roomId, {
        ...local,
        code: normalizeRoomCode(local.code),
      });
    }
  }
  return Array.from(map.values());
}

export function getCreatorRoomsFromStorage(): CreatorRoomSession[] {
  try {
    const raw = window.localStorage.getItem(CREATOR_ROOMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as CreatorRoomSession[]) : [];
  } catch {
    return [];
  }
}

export function getCreatorSessionForRoom(roomId: string): CreatorRoomSession | null {
  return getCreatorRoomsFromStorage().find((item) => item.roomId === roomId) ?? null;
}

export function saveCreatorRoomSession(session: CreatorRoomSession): void {
  try {
    const normalizedSession: CreatorRoomSession = {
      ...session,
      code: normalizeRoomCode(session.code),
    };
    const existingList = getCreatorRoomsFromStorage().filter(
      (item) => item.roomId !== normalizedSession.roomId
    );
    const updated = [normalizedSession, ...existingList];
    window.localStorage.setItem(CREATOR_ROOMS_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage unavailability.
  }
}

export function removeCreatorRoomSession(roomId: string): void {
  try {
    const existingList = getCreatorRoomsFromStorage().filter(
      (item) => item.roomId !== roomId
    );
    window.localStorage.setItem(
      CREATOR_ROOMS_STORAGE_KEY,
      JSON.stringify(existingList)
    );
  } catch {
    // Ignore storage unavailability.
  }
}

export function getVisitorSessionForRoom(roomId: string): VisitorRoomSession | null {
  try {
    const raw = window.localStorage.getItem(VISITOR_SESSIONS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, VisitorRoomSession>;
    return parsed?.[roomId] ?? null;
  } catch {
    return null;
  }
}

export function saveVisitorSessionForRoom(session: VisitorRoomSession): void {
  try {
    const normalizedSession: VisitorRoomSession = {
      ...session,
      code: normalizeRoomCode(session.code),
    };
    const raw = window.localStorage.getItem(VISITOR_SESSIONS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, VisitorRoomSession>) : {};
    parsed[normalizedSession.roomId] = normalizedSession;
    window.localStorage.setItem(VISITOR_SESSIONS_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage unavailability.
  }
}

export function clearVisitorSessionForRoom(roomId: string): void {
  try {
    const raw = window.localStorage.getItem(VISITOR_SESSIONS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, VisitorRoomSession>;
    delete parsed[roomId];
    window.localStorage.setItem(VISITOR_SESSIONS_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage unavailability.
  }
}

// --- API mapping (server JSON -> client records) -------------------------------------

function extractAvatarFields(
  data: Record<string, unknown>
): Partial<AvatarIdentity> {
  if (
    data.avatarType === undefined &&
    data.avatarIcon === undefined &&
    data.avatarUrl === undefined
  ) {
    return {};
  }
  const normalized = normalizeAvatarIdentity({
    avatarType: data.avatarType,
    avatarIcon: data.avatarIcon,
    avatarUrl: data.avatarUrl,
  });
  return {
    avatarType: normalized.avatarType,
    avatarIcon: normalized.avatarIcon,
    ...(normalized.avatarUrl ? { avatarUrl: normalized.avatarUrl } : {}),
  };
}

function extractSenderAvatarFields(data: Record<string, unknown>): {
  senderAvatarType?: AvatarType;
  senderAvatarIcon?: PresetAvatarIconId;
  senderAvatarUrl?: string;
} {
  if (
    data.senderAvatarType === undefined &&
    data.senderAvatarIcon === undefined &&
    data.senderAvatarUrl === undefined
  ) {
    return {};
  }
  const normalized = normalizeAvatarIdentity({
    avatarType: data.senderAvatarType,
    avatarIcon: data.senderAvatarIcon,
    avatarUrl: data.senderAvatarUrl,
  });
  return {
    senderAvatarType: normalized.avatarType,
    senderAvatarIcon: normalized.avatarIcon,
    ...(normalized.avatarUrl ? { senderAvatarUrl: normalized.avatarUrl } : {}),
  };
}

export function extractMessageMediaFields(data: Record<string, unknown>): {
  mediaType?: RoomMediaType;
  mediaUrl?: string;
  mediaThumbUrl?: string;
  mediaDurationSec?: number;
} {
  const rawType = data.mediaType;
  if (rawType !== 'image' && rawType !== 'video' && rawType !== 'audio') {
    return {};
  }
  const safeMediaUrl = sanitizeRoomMediaUrl(data.mediaUrl);
  if (!safeMediaUrl) {
    return {};
  }
  const safeThumbUrl =
    rawType === 'video' ? sanitizeRoomMediaUrl(data.mediaThumbUrl) : undefined;
  const rawDuration = data.mediaDurationSec;
  const mediaDurationSec =
    rawType === 'audio' &&
    typeof rawDuration === 'number' &&
    Number.isFinite(rawDuration) &&
    rawDuration > 0 &&
    rawDuration <= 120
      ? rawDuration
      : undefined;
  return {
    mediaType: rawType,
    mediaUrl: safeMediaUrl,
    ...(safeThumbUrl ? { mediaThumbUrl: safeThumbUrl } : {}),
    ...(mediaDurationSec !== undefined ? { mediaDurationSec } : {}),
  };
}

function mapMemberRecord(raw: Record<string, unknown>): RoomMemberRecord {
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    name: typeof raw.name === 'string' ? raw.name : '',
    status:
      raw.status === 'removed'
        ? 'removed'
        : raw.status === 'banned'
          ? 'banned'
          : 'approved',
    ...(typeof raw.roomCode === 'string' ? { roomCode: raw.roomCode } : {}),
    isCreator: raw.isCreator === true,
    ...(typeof raw.userId === 'string' ? { userId: raw.userId } : {}),
    ...(raw.memberType === 'human' || raw.memberType === 'ai'
      ? { memberType: raw.memberType }
      : {}),
    ...extractAvatarFields(raw),
    createdAt: toDateOrNull(raw.createdAt),
    updatedAt: toDateOrNull(raw.updatedAt),
  };
}

function mapApiMessage(raw: ApiRoomMessage): RoomMessageRecord {
  const data: Record<string, unknown> = { ...raw };
  // The API nests media under `media`; the client record is flat.
  if (raw.media) {
    data.mediaType = raw.media.mediaType;
    data.mediaUrl = raw.media.mediaUrl;
    if (raw.media.mediaThumbUrl) data.mediaThumbUrl = raw.media.mediaThumbUrl;
    if (raw.media.mediaDurationSec !== undefined) {
      data.mediaDurationSec = raw.media.mediaDurationSec;
    }
  }
  return {
    id: raw.id,
    senderName: typeof raw.senderName === 'string' ? raw.senderName : '',
    memberId: typeof raw.memberId === 'string' ? raw.memberId : null,
    ...(typeof raw.senderUid === 'string' ? { senderUid: raw.senderUid } : {}),
    ...extractSenderAvatarFields(data),
    text: typeof raw.text === 'string' ? raw.text : '',
    ...extractMessageMediaFields(data),
    ...(typeof raw.replyToMessageId === 'string'
      ? { replyToMessageId: raw.replyToMessageId }
      : {}),
    ...(raw.edited === true ? { edited: true } : {}),
    ...(Array.isArray(raw.mentions) ? { mentions: [...raw.mentions] } : {}),
    ts: toDateOrNull(raw.ts),
  };
}

function mapPresenceRecord(raw: Record<string, unknown>): RoomPresenceRecord {
  const avatar = extractAvatarFields(raw);
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    memberId: typeof raw.memberId === 'string' ? raw.memberId : '',
    uid: typeof raw.uid === 'string' ? raw.uid : '',
    name: typeof raw.name === 'string' ? raw.name : '',
    isCreator: raw.isCreator === true,
    isOnline: raw.isOnline === true,
    ...avatar,
    roomCode: typeof raw.roomCode === 'string' ? raw.roomCode : '',
    lastSeen: toDateOrNull(raw.lastSeen),
    // SPEC-TYPING-1.0.0 §3.2: the 30 s poll carries it too; the
    // indicator reads from the 5 s version tick instead.
    ...(raw.typingUntil ? { typingUntil: toDateOrNull(raw.typingUntil) } : {}),
  };
}

function mapSearchResult(data: Record<string, unknown>): RoomSearchResult {
  return {
    id: typeof data.id === 'string' ? data.id : '',
    name: typeof data.name === 'string' ? data.name : '',
    description:
      typeof data.description === 'string' && data.description.length > 0
        ? data.description
        : null,
    createdAt: toDateOrNull(data.createdAt),
  };
}

// --- Room creation / public info / search --------------------------------------------

export async function createRoom(
  input: CreateRoomInput,
  deps?: ApiFetchDeps
): Promise<CreateRoomResult> {
  const name = input.name.trim();
  const code = normalizeRoomCode(input.code);
  const description = input.description?.trim() ?? '';
  const creatorName = (input.creatorName?.trim() || 'منشئ الغرفة').slice(
    0,
    MESSAGE_CONSTRAINTS.senderNameMaxLength
  );

  if (
    name.length < ROOM_CONSTRAINTS.nameMinLength ||
    name.length > ROOM_CONSTRAINTS.nameMaxLength
  ) {
    throw new Error(
      `يجب أن يكون اسم الغرفة بين ${ROOM_CONSTRAINTS.nameMinLength} و${ROOM_CONSTRAINTS.nameMaxLength} حرفاً.`
    );
  }
  if (description.length > ROOM_CONSTRAINTS.descriptionMaxLength) {
    throw new Error(
      `يجب ألا يتجاوز وصف الغرفة ${ROOM_CONSTRAINTS.descriptionMaxLength} حرفاً.`
    );
  }
  if (
    code.length < ROOM_CONSTRAINTS.codeMinLength ||
    code.length > ROOM_CONSTRAINTS.codeMaxLength
  ) {
    throw new Error(
      `يجب أن يكون رمز الدخول بين ${ROOM_CONSTRAINTS.codeMinLength} و${ROOM_CONSTRAINTS.codeMaxLength} حرفاً.`
    );
  }

  requireAuth(deps);
  const hasCreatorAvatar =
    input.creatorAvatarType !== undefined ||
    input.creatorAvatarIcon !== undefined ||
    input.creatorAvatarUrl !== undefined;
  const creatorAvatar = hasCreatorAvatar
    ? normalizeAvatarIdentity({
        avatarType: input.creatorAvatarType,
        avatarIcon: input.creatorAvatarIcon,
        avatarUrl: input.creatorAvatarUrl,
      })
    : null;

  const payload = await apiFetch('/api/rooms', {
    method: 'POST',
    body: {
      name,
      ...(description ? { description } : {}),
      code,
      creatorName,
      ...(creatorAvatar
        ? {
            avatar: {
              avatarType: creatorAvatar.avatarType,
              avatarIcon: creatorAvatar.avatarIcon,
              ...(creatorAvatar.avatarUrl
                ? { avatarUrl: creatorAvatar.avatarUrl }
                : {}),
            },
          }
        : {}),
    },
    ...deps,
  });
  const roomId = typeof payload.roomId === 'string' ? payload.roomId : '';
  const creatorToken =
    typeof payload.creatorToken === 'string' ? payload.creatorToken : '';
  const creatorMemberId =
    typeof payload.memberId === 'string' ? payload.memberId : '';
  if (!roomId || !creatorToken || !creatorMemberId) {
    throw new Error('تعذر إنشاء الغرفة حالياً.');
  }
  saveCreatorRoomSession({
    roomId,
    roomName: name,
    code,
    creatorToken,
    creatorMemberId,
    creatorName,
  });
  return { roomId, creatorToken, creatorMemberId, creatorName };
}

export async function getRoomPublicInfo(
  roomId: string,
  deps?: ApiFetchDeps
): Promise<RoomSearchResult | null> {
  const validRoomId = assertValidRoomId(roomId);
  try {
    const payload = await apiFetch(`/api/rooms/${validRoomId}`, {
      auth: 'none',
      ...deps,
    });
    if (!payload.room || typeof payload.room !== 'object') return null;
    return mapSearchResult(payload.room as Record<string, unknown>);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

// §7.1: public info is fetched once on entry + on focus — no polling.
export function subscribeRoomPublicInfo(
  roomId: string,
  onInfo: (info: RoomSearchResult | null) => void,
  onError?: (error: Error) => void,
  deps?: ApiFetchDeps
): () => void {
  const validRoomId = assertValidRoomId(roomId);
  let stopped = false;
  const load = () => {
    void getRoomPublicInfo(validRoomId, deps)
      .then((info) => {
        if (!stopped) onInfo(info);
      })
      .catch((err) => {
        if (!stopped && onError && err instanceof Error) onError(err);
      });
  };
  load();
  const onFocus = () => {
    if (!document.hidden) load();
  };
  // Another test (or a partial jsdom) may leave a window without
  // addEventListener — guard the method itself, not just the object.
  const hasFocusEvents =
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function';
  if (hasFocusEvents) {
    window.addEventListener('focus', onFocus);
  }
  return () => {
    stopped = true;
    if (hasFocusEvents) {
      window.removeEventListener('focus', onFocus);
    }
  };
}

export function filterRoomsByName(
  rooms: RoomSearchResult[],
  queryText = ''
): RoomSearchResult[] {
  const needle = queryText.trim().toLowerCase();
  if (!needle) {
    return rooms;
  }
  return rooms.filter((room) => room.name.toLowerCase().includes(needle));
}

export async function searchRooms(
  queryText = '',
  deps?: ApiFetchDeps
): Promise<RoomSearchResult[]> {
  // The server filters by name prefix (q); the client keeps its
  // substring filter on top so search behaviour is unchanged.
  const params = new URLSearchParams({ limit: '100' });
  const needle = queryText.trim();
  if (needle) params.set('q', needle);
  const payload = await apiFetch(`/api/rooms?${params.toString()}`, {
    auth: 'none',
    ...deps,
  });
  const list = Array.isArray(payload.rooms)
    ? (payload.rooms as Record<string, unknown>[]).map(mapSearchResult)
    : [];
  return filterRoomsByName(list, queryText);
}


// The Firestore error helpers are gone with the SDK; the seam paths
// below only need the permission-denied distinction (a denied read
// means "not the creator / not visible", never a crash).
function isPermissionDeniedError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'permission-denied'
  );
}

type MessageReadResult =
  | { status: 'found'; message: RoomMessageRecord }
  | { status: 'missing' }
  | { status: 'denied' };

async function tryReadMessageRecord(
  roomId: string,
  messageId: string,
  deps?: {
    readMessage?: (
      roomId: string,
      messageId: string
    ) => Promise<RoomMessageRecord | null>;
  }
): Promise<MessageReadResult> {
  // No read seam: the API path lets the server validate the target,
  // so the client-side check is skipped (treated as 'denied', which
  // the callers treat as "proceed, the server is the backstop").
  if (!deps?.readMessage) return { status: 'denied' };
  try {
    const message = await deps.readMessage(roomId, messageId);
    return message ? { status: 'found', message } : { status: 'missing' };
  } catch (error) {
    if (isPermissionDeniedError(error)) return { status: 'denied' };
    throw error;
  }
}

// --- Join gate: verify code + creator resolution ---------------------------------

export interface RoomVerifyDeps {
  // Kept for tests (the server verifies the code now).
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
  readRoomDoc?: (roomId: string) => Promise<{ code?: string } | null>;
  queryMembersByCode?: (
    roomId: string,
    code: string
  ) => Promise<RoomMemberRecord[]>;
  verifyMessagesByCode?: (roomId: string, code: string) => Promise<void>;
  fetchMembers?: (roomId: string) => Promise<RoomMemberRecord[]>;
}

export async function verifyRoomCodeAndFetchMembers(
  roomId: string,
  roomCode: string,
  deps: RoomVerifyDeps = {}
): Promise<RoomMemberRecord[]> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }

  // Seam path (tests): the room doc is read through the injected dep
  // and the code is compared locally — a missing room and a wrong code
  // throw the same unified message (SECFIX-1 FIX-3).
  let roomDocVerified = false;
  if (deps.readRoomDoc) {
    try {
      const roomDoc = await deps.readRoomDoc(validRoomId);
      if (!roomDoc) {
        // SECFIX-1 FIX-3: the join gate shows ONE message for a missing
        // room and a wrong code — the existence distinction lives in this
        // log only, never in the UI.
        console.debug('[rooms] verify: room doc missing', validRoomId);
        throw new Error('الرمز غير صحيح');
      }
      const liveCode =
        typeof roomDoc.code === 'string' ? normalizeRoomCode(roomDoc.code) : '';
      if (!liveCode || liveCode !== code) {
        throw new Error('الرمز غير صحيح');
      }
      roomDocVerified = true;
    } catch (roomReadErr) {
      if (
        roomReadErr instanceof Error &&
        roomReadErr.message === 'الرمز غير صحيح'
      ) {
        throw roomReadErr;
      }
      if (!isPermissionDeniedError(roomReadErr)) throw roomReadErr;
    }
  } else {
    // API path: the server verifies the code (POST verify-code) and
    // never distinguishes a missing room from a wrong code.
    requireAuth(deps);
    await apiFetch(`/api/rooms/${validRoomId}/verify-code`, {
      method: 'POST',
      body: { code },
      fetchImpl: deps.fetchImpl,
      getIdToken: deps.getIdToken,
    });
    roomDocVerified = true;
  }

  const verifyMessagesGate = async (): Promise<void> => {
    if (deps.verifyMessagesByCode) {
      try {
        await deps.verifyMessagesByCode(validRoomId, code);
      } catch (err) {
        if (err instanceof Error && err.message === 'الرمز غير صحيح') throw err;
        if (isPermissionDeniedError(err)) throw new Error('الرمز غير صحيح');
        throw err;
      }
      return;
    }
    // API path: the verify-code POST above already proved the code.
  };

  let members: RoomMemberRecord[] = [];
  let membersDenied = false;
  if (deps.queryMembersByCode) {
    try {
      members = await deps.queryMembersByCode(validRoomId, code);
    } catch (queryErr) {
      if (!isPermissionDeniedError(queryErr)) throw queryErr;
      membersDenied = true;
    }
  } else if (deps.fetchMembers) {
    try {
      members = await deps.fetchMembers(validRoomId);
    } catch {
      membersDenied = true;
    }
  } else {
    try {
      members = await listRoomMembers(validRoomId, {
        fetchImpl: deps.fetchImpl,
        getIdToken: deps.getIdToken,
      });
    } catch {
      // Visitors get 403 on the members list — the icon picker then
      // shows every icon free and approval re-resolves server-side.
      membersDenied = true;
    }
  }

  if (membersDenied || (!roomDocVerified && members.length === 0)) {
    await verifyMessagesGate();
    return [...members].sort((a, b) => {
      const ta = a.createdAt ? a.createdAt.getTime() : 0;
      const tb = b.createdAt ? b.createdAt.getTime() : 0;
      return ta - tb;
    });
  }
  if (members.length === 0) {
    throw new Error('الرمز غير صحيح');
  }
  return [...members].sort((a, b) => {
    const ta = a.createdAt ? a.createdAt.getTime() : 0;
    const tb = b.createdAt ? b.createdAt.getTime() : 0;
    return ta - tb;
  });
}

export async function listRoomMembers(
  roomId: string,
  deps?: ApiFetchDeps
): Promise<RoomMemberRecord[]> {
  const validRoomId = assertValidRoomId(roomId);
  requireAuth(deps);
  const payload = await apiFetch(`/api/rooms/${validRoomId}/members`, { ...deps });
  const list = Array.isArray(payload.members)
    ? (payload.members as Record<string, unknown>[]).map(mapMemberRecord)
    : [];
  return list;
}

export async function getRoomMemberById(
  roomId: string,
  memberId: string
): Promise<RoomMemberRecord | null> {
  const validRoomId = assertValidRoomId(roomId);
  const validMemberId = memberId.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validMemberId)) return null;
  try {
    const members = await listRoomMembers(validRoomId);
    return members.find((member) => member.id === validMemberId) ?? null;
  } catch {
    return null;
  }
}

export function findCreatorMember(
  members: RoomMemberRecord[],
  uid: string
): RoomMemberRecord | null {
  return (
    members.find(
      (m) => m.isCreator && m.userId === uid && m.status === 'approved'
    ) ?? null
  );
}

export function creatorMemberFromUserRoom(
  userRoom: UserRoomRecord,
  fallbackMemberId?: string
): RoomMemberRecord {
  return {
    // A legacy synced entry may lack memberId — fall back to the local
    // creator session's id so presence/messages never get an empty id.
    id: userRoom.memberId ?? fallbackMemberId ?? '',
    name: userRoom.memberName || 'منشئ الغرفة',
    status: 'approved',
    roomCode: normalizeRoomCode(userRoom.roomCode),
    isCreator: true,
    createdAt: null,
    updatedAt: null,
  };
}

export interface CreatorEntryResolution {
  canEnter: boolean;
  member: RoomMemberRecord | null;
  needsMemberLookup: boolean;
}

/**
 * Decides whether the current user enters the room directly as its
 * creator — on ANY visit (rooms list, search, link/QR, reload,
 * post-creation), with no in-memory flag. (SPEC-SCR §2.2.)
 *
 * - When live member docs are available they decide: a creator doc for
 *   the uid unlocks; a missing creator doc (deleted server-side) never
 *   unlocks, even when the synced entry still says 'creator'.
 * - Without member docs, a synced entry with role 'creator' unlocks when
 *   it carries a creator token; without a token the caller must look the
 *   member doc up live (needsMemberLookup) instead of guessing.
 */
export function resolveCreatorDirectEntry(args: {
  userRoom?: UserRoomRecord | null;
  members?: RoomMemberRecord[] | null;
  uid?: string | null;
  // Fix round (REVIEW N1): a legacy synced entry may lack memberId — the
  // caller passes the local creator session's member id so the
  // synthesized member never gets an empty id (same fallback as
  // creatorMemberFromUserRoom).
  fallbackMemberId?: string;
}): CreatorEntryResolution {
  const { userRoom, members, uid, fallbackMemberId } = args;
  if (members) {
    const live = uid ? findCreatorMember(members, uid) : null;
    if (live) {
      return { canEnter: true, member: live, needsMemberLookup: false };
    }
    return { canEnter: false, member: null, needsMemberLookup: false };
  }
  if (userRoom?.role === 'creator') {
    if (userRoom.creatorToken) {
      return {
        canEnter: true,
        member: creatorMemberFromUserRoom(userRoom, fallbackMemberId),
        needsMemberLookup: false,
      };
    }
    return { canEnter: false, member: null, needsMemberLookup: true };
  }
  return { canEnter: false, member: null, needsMemberLookup: false };
}

// --- Join by code / join requests (SPEC-JOINCODE-1.0.0) ------------------
// The room code IS the invitation: a valid code joins directly
// (joinRoomByCode → kind:'joined'), a body without a code is only a
// join request (submitJoinRequest → kind:'pending', or kind:'joined'
// when the caller is already an approved member). Both hit the same
// unified endpoint POST /api/rooms/{id}/join-requests; the server
// re-verifies the code and resolves the icon (D2, §4.1 step 7).

export interface JoinRoomByCodeDeps extends ApiFetchDeps {
  // Declared type («إنسان» / «وكيل AI») chosen on the join screen.
  memberType?: MemberType;
  getUid?: () => string;
  fetchMembers?: (roomId: string, code: string) => Promise<RoomMemberRecord[]>;
  createMemberDoc?: (
    roomId: string,
    payload: Record<string, unknown>
  ) => Promise<string>;
  syncUserRoom?: (
    uid: string,
    entry: Parameters<typeof upsertUserRoomEntry>[1]
  ) => Promise<void>;
  roomName?: string;
}

export type JoinRoomByCodeResult = {
  kind: 'joined';
  memberId: string;
  room: { id: string; name: string };
};

export async function joinRoomByCode(
  roomId: string,
  roomCode: string,
  visitorName: string,
  avatar?: {
    avatarType?: AvatarType;
    avatarIcon?: string;
    avatarUrl?: string;
  },
  deps?: JoinRoomByCodeDeps
): Promise<JoinRoomByCodeResult> {
  const uid = deps?.getUid ? deps.getUid() : requireAuthenticatedUid();
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  const name = visitorName.trim();
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  if (!name || name.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
    throw new Error(
      `يجب أن يكون الاسم بين 1 و${MESSAGE_CONSTRAINTS.senderNameMaxLength} حرفاً.`
    );
  }
  const hasAvatar = Boolean(
    avatar &&
      (avatar.avatarType !== undefined ||
        avatar.avatarIcon !== undefined ||
        avatar.avatarUrl !== undefined)
  );
  const normalizedAvatar = hasAvatar
    ? normalizeAvatarIdentity(avatar)
    : null;

  // Seam path (tests): the creator/removed guards and the icon choice
  // run client-side, the member is created through the injected seams.
  if (deps?.fetchMembers || deps?.createMemberDoc || deps?.syncUserRoom) {
    const existingMembers = deps?.fetchMembers
      ? await deps.fetchMembers(validRoomId, code)
      : await verifyRoomCodeAndFetchMembers(validRoomId, code);

    // SPEC-SCR §2.2: the creator already owns his creator doc — he can
    // never join his own room. Refuse before anything is created.
    const creatorDoc = existingMembers.find(
      (m) => m.isCreator && m.userId === uid
    );
    if (creatorDoc) {
      throw new Error('أنت منشئ هذه الغرفة ولا تحتاج إلى طلب دخول.');
    }
    const ownRemoved = existingMembers.find(
      (m) => !m.isCreator && m.userId === uid && m.status === 'removed'
    );
    if (ownRemoved) {
      throw new Error('تم إخراجك من هذه الغرفة.');
    }

    // SPEC-CHATAPI-1.0.0 §9 F5 (REV-B3): a taken profile icon never
    // travels into the member as-is — pick a free icon instead.
    const joinAvatar =
      normalizedAvatar &&
      normalizedAvatar.avatarType === 'icon' &&
      isPresetAvatarIconId(normalizedAvatar.avatarIcon)
        ? {
            ...normalizedAvatar,
            avatarIcon:
              chooseIconForJoin(existingMembers, normalizedAvatar.avatarIcon) ??
              normalizedAvatar.avatarIcon,
          }
        : normalizedAvatar;

    const memberPayload: Record<string, unknown> = {
      name,
      status: 'approved',
      roomCode: code,
      isCreator: false,
      uid,
      ...(deps?.memberType ? { memberType: deps.memberType } : {}),
      ...(joinAvatar
        ? {
            avatarType: joinAvatar.avatarType,
            avatarIcon: joinAvatar.avatarIcon,
            ...(joinAvatar.avatarUrl
              ? { avatarUrl: joinAvatar.avatarUrl }
              : {}),
          }
        : {}),
      createdAt: new Date(),
    };

    const memberId = deps?.createMemberDoc
      ? await deps.createMemberDoc(validRoomId, memberPayload)
      : `mem_${Math.random().toString(36).slice(2)}`;
    const syncEntry = deps?.syncUserRoom ?? upsertUserRoomEntry;
    await syncEntry(uid, {
      roomId: validRoomId,
      roomName: deps?.roomName?.trim() || validRoomId,
      role: 'member',
      roomCode: code,
      memberId,
      memberName: name,
    });
    saveVisitorSessionForRoom({
      roomId: validRoomId,
      code,
      memberId,
      memberName: name,
      status: 'approved',
    });
    return {
      kind: 'joined',
      memberId,
      room: { id: validRoomId, name: deps?.roomName?.trim() || validRoomId },
    };
  }

  // API path: the server checks the code, the creator/removed guards
  // and the icon, and writes the member in one atomic bundle.
  const payload = await apiFetch(`/api/rooms/${validRoomId}/join-requests`, {
    method: 'POST',
    body: {
      name,
      roomCode: code,
      ...(deps?.memberType ? { memberType: deps.memberType } : {}),
      ...(normalizedAvatar
        ? {
            avatar: {
              avatarType: normalizedAvatar.avatarType,
              avatarIcon: normalizedAvatar.avatarIcon,
              ...(normalizedAvatar.avatarUrl
                ? { avatarUrl: normalizedAvatar.avatarUrl }
                : {}),
            },
          }
        : {}),
    },
    defaultError: 'تعذّر الدخول حالياً. يرجى المحاولة مرة أخرى.',
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps?.getIdToken ? { getIdToken: deps.getIdToken } : {}),
  });
  const memberId = typeof payload.memberId === 'string' ? payload.memberId : '';
  const room =
    payload.room && typeof payload.room === 'object'
      ? (payload.room as Record<string, unknown>)
      : null;
  if (payload.kind !== 'joined' || !memberId || !room) {
    throw new Error('تعذّر الدخول حالياً. يرجى المحاولة مرة أخرى.');
  }
  saveVisitorSessionForRoom({
    roomId: validRoomId,
    code,
    memberId,
    memberName: name,
    status: 'approved',
  });
  return {
    kind: 'joined',
    memberId,
    room: {
      id: typeof room.id === 'string' ? room.id : validRoomId,
      name: typeof room.name === 'string' ? room.name : validRoomId,
    },
  };
}

export interface SubmitJoinRequestDeps extends ApiFetchDeps {
  memberType?: MemberType;
  getUid?: () => string;
}

export async function submitJoinRequest(
  roomId: string,
  visitorName: string,
  roomName?: string,
  avatar?: {
    avatarType?: AvatarType;
    avatarIcon?: string;
    avatarUrl?: string;
  },
  deps?: SubmitJoinRequestDeps
): Promise<SubmitJoinResult> {
  if (!deps?.getIdToken && !deps?.getUid) {
    requireAuthenticatedUid();
  }
  const validRoomId = assertValidRoomId(roomId);
  const name = visitorName.trim();
  if (!name || name.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
    throw new Error(
      `يجب أن يكون الاسم بين 1 و${MESSAGE_CONSTRAINTS.senderNameMaxLength} حرفاً.`
    );
  }
  const hasAvatar = Boolean(
    avatar &&
      (avatar.avatarType !== undefined ||
        avatar.avatarIcon !== undefined ||
        avatar.avatarUrl !== undefined)
  );
  const normalizedAvatar = hasAvatar
    ? normalizeAvatarIdentity(avatar)
    : null;

  // API path only (SPEC-JOINCODE-1.0.0 §5): a join request carries NO
  // roomCode — the code-less body is what makes it a request. The
  // server stores room_code '' and the creator approves against the
  // live code (D10). No member list is available here, so no
  // client-side icon resolution: the avatar travels as picked.
  const payload = await apiFetch(`/api/rooms/${validRoomId}/join-requests`, {
    method: 'POST',
    body: {
      name,
      ...(deps?.memberType ? { memberType: deps.memberType } : {}),
      ...(normalizedAvatar
        ? {
            avatar: {
              avatarType: normalizedAvatar.avatarType,
              avatarIcon: normalizedAvatar.avatarIcon,
              ...(normalizedAvatar.avatarUrl
                ? { avatarUrl: normalizedAvatar.avatarUrl }
                : {}),
            },
          }
        : {}),
    },
    defaultError: 'تعذّر إرسال طلب الانضمام حالياً. يرجى المحاولة مرة أخرى.',
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps?.getIdToken ? { getIdToken: deps.getIdToken } : {}),
  });
  // Already an approved member: the server answers kind:'joined'
  // (own-membership gate) instead of creating a pending request.
  // Save an approved session — keeping any code already stored for
  // this room — and let the caller unlock the room at once.
  if (payload.kind === 'joined') {
    const memberId =
      typeof payload.memberId === 'string' ? payload.memberId : '';
    if (!memberId) {
      throw new Error('تعذّر إرسال طلب الانضمام حالياً.');
    }
    const room =
      payload.room && typeof payload.room === 'object'
        ? (payload.room as Record<string, unknown>)
        : null;
    saveVisitorSessionForRoom({
      roomId: validRoomId,
      code: getVisitorSessionForRoom(validRoomId)?.code ?? '',
      memberId,
      memberName: name,
      status: 'approved',
    });
    return {
      kind: 'joined',
      memberId,
      room: {
        id: typeof room?.id === 'string' ? room.id : validRoomId,
        name:
          typeof room?.name === 'string'
            ? room.name
            : roomName?.trim() || validRoomId,
      },
    };
  }
  const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
  if (!requestId) {
    throw new Error('تعذّر إرسال طلب الانضمام حالياً.');
  }
  saveVisitorSessionForRoom({
    roomId: validRoomId,
    code: '',
    requestId,
    memberName: name,
    status: 'pending',
  });
  return { kind: 'pending', requestId };
}

export type SubmitJoinResult = {
  kind: 'joined' | 'pending';
  requestId?: string;
  memberId?: string;
  room?: { id: string; name: string };
};

async function listJoinRequestsFull(
  roomId: string,
  deps?: ApiFetchDeps
): Promise<{ requests: JoinRequestWithDecision[]; history: MemberHistoryRecord[] }> {
  const validRoomId = assertValidRoomId(roomId);
  requireAuth(deps);
  const payload = await apiFetch(`/api/rooms/${validRoomId}/join-requests`, { ...deps });
  const requests = Array.isArray(payload.requests)
    ? (payload.requests as Record<string, unknown>[]).map((r) => ({
        id: typeof r.id === 'string' ? r.id : '',
        name: typeof r.name === 'string' ? r.name : '',
        ...(typeof r.uid === 'string' ? { uid: r.uid } : {}),
        ...(r.memberType === 'human' || r.memberType === 'ai'
          ? { memberType: r.memberType as MemberType }
          : {}),
        ...extractAvatarFields(r),
        createdAt: toDateOrNull(r.createdAt),
      }))
    : [];
  const decisions = Array.isArray(payload.decisions)
    ? (payload.decisions as Record<string, unknown>[]).map((d) => ({
        requestId: typeof d.requestId === 'string' ? d.requestId : '',
        memberId:
          typeof d.memberId === 'string' && d.memberId.length > 0
            ? d.memberId
            : null,
        name: typeof d.name === 'string' ? d.name : '',
        status: (d.status === 'rejected' ? 'rejected' : 'approved') as
          | 'approved'
          | 'rejected',
        ...(typeof d.uid === 'string' ? { uid: d.uid } : {}),
        ts: toDateOrNull(d.ts),
      }))
    : [];
  const decisionByRequest = new Map(decisions.map((d) => [d.requestId, d]));
  const history = Array.isArray(payload.history)
    ? (payload.history as Record<string, unknown>[]).map((h) => ({
        id: typeof h.id === 'string' ? h.id : '',
        memberId: typeof h.memberId === 'string' ? h.memberId : '',
        memberName: typeof h.memberName === 'string' ? h.memberName : '',
        eventType: (
          h.eventType === 'rank_changed'
            ? 'rank_changed'
            : h.eventType === 'removed'
              ? 'removed'
              : 'joined'
        ) as 'joined' | 'rank_changed' | 'removed',
        ts: toDateOrNull(h.ts),
      }))
    : [];
  return {
    requests: requests.map((request) => ({
      request,
      decision: decisionByRequest.get(request.id) ?? null,
    })),
    history,
  };
}

export async function listJoinRequests(
  roomId: string,
  deps?: ApiFetchDeps
): Promise<JoinRequestWithDecision[]> {
  const { requests } = await listJoinRequestsFull(roomId, deps);
  return requests;
}

export async function getJoinDecision(
  roomId: string,
  requestId: string,
  deps?: ApiFetchDeps
): Promise<JoinDecisionRecord | null> {
  const validRoomId = assertValidRoomId(roomId);
  const validRequestId = requestId.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validRequestId)) return null;
  requireAuth(deps);
  try {
    const payload = await apiFetch(
      `/api/rooms/${validRoomId}/join-decision/${validRequestId}`,
      { ...deps }
    );
    if (!payload.decision || typeof payload.decision !== 'object') return null;
    const d = payload.decision as Record<string, unknown>;
    return {
      requestId: validRequestId,
      memberId: typeof d.memberId === 'string' ? d.memberId : null,
      name: typeof d.name === 'string' ? d.name : '',
      status: d.status === 'rejected' ? 'rejected' : 'approved',
      ...(typeof d.uid === 'string' ? { uid: d.uid } : {}),
      ts: toDateOrNull(d.ts),
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

// §7.1: join decision polls every 5 s while pending, then stops.
export function subscribeJoinDecision(
  roomId: string,
  requestId: string,
  onDecision: (decision: JoinDecisionRecord | null) => void,
  onError?: (error: Error) => void
): () => void {
  const validRoomId = assertValidRoomId(roomId);
  const validRequestId = requestId.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validRequestId)) {
    return () => undefined;
  }
  let stopped = false;
  const stop = createPoller(
    async () => {
      const decision = await getJoinDecision(validRoomId, validRequestId);
      if (!stopped && decision) {
        onDecision(decision);
        stop();
      }
    },
    {
      intervalMs: 5000,
      // Msgload fix: onError used to fire on the FIRST failed tick,
      // flashing the red banner while retries were still coming.
      // Route it through onQuietError (3 consecutive failures);
      // cached/last-good messages stay on screen meanwhile.
      onQuietError: onError,
      backoffOnError: true,
      maxIntervalMs: 30_000,
    }
  );
  return () => {
    stopped = true;
    stop();
  };
}

export function subscribeRoomMembers(
  roomId: string,
  roomCode: string,
  onMembers: (members: RoomMemberRecord[]) => void,
  onError?: (error: Error) => void,
  options?: { ownerUserId?: string }
): () => void {
  const validRoomId = assertValidRoomId(roomId);
  void normalizeRoomCode(roomCode);
  // §7.2: members are not polled blindly. This wrapper loads once on
  // entry + on window focus; the version-gated refresh lives in
  // RoomPage, which re-fetches via the 5 s version tick wired into
  // subscribeRoomMessages (B2) whenever membersVersion changes.
  let stopped = false;
  const load = () => {
    void listRoomMembers(validRoomId)
      .then((members) => {
        if (stopped) return;
        onMembers(
          options?.ownerUserId
            ? members.filter((m) => m.userId === options.ownerUserId)
            : members
        );
      })
      .catch((err) => {
        if (!stopped && onError && err instanceof Error) {
          onError(err);
        }
      });
  };
  load();
  const onFocus = () => {
    if (!document.hidden) load();
  };
  // Another test (or a partial jsdom) may leave a window without
  // addEventListener — guard the method itself, not just the object.
  const hasFocusEvents =
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function';
  if (hasFocusEvents) {
    window.addEventListener('focus', onFocus);
  }
  return () => {
    stopped = true;
    if (hasFocusEvents) {
      window.removeEventListener('focus', onFocus);
    }
  };
}

export function subscribeRoomMember(
  roomId: string,
  memberId: string,
  onMember: (member: RoomMemberRecord | null) => void,
  onError?: (error: Error) => void
): () => void {
  const validRoomId = assertValidRoomId(roomId);
  const validMemberId = memberId.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validMemberId)) {
    return () => undefined;
  }
  return subscribeRoomMembers(
    validRoomId,
    '',
    (members) => {
      onMember(members.find((m) => m.id === validMemberId) ?? null);
    },
    onError
  );
}

export interface CreatorRoomState {
  requests: JoinRequestWithDecision[];
  members: RoomMemberRecord[];
  history: MemberHistoryRecord[];
}

export function subscribeCreatorRoomState(
  roomId: string,
  roomCode: string,
  onState: (state: CreatorRoomState) => void,
  onError?: (error: Error) => void,
  options?: { deps?: ApiFetchDeps }
): () => void {
  const validRoomId = assertValidRoomId(roomId);
  void normalizeRoomCode(roomCode);
  // §7.2: creator state polls every 10 s (requests + history in one
  // tick), paused while hidden. B2 (§7.1): the member list is
  // re-fetched ONLY when membersVersion changes — the version check
  // rides the same tick, and a version failure falls back to a
  // members re-fetch rather than stalling the creator state.
  let stopped = false;
  let lastMembersVersion: number | null = null;
  let lastMembers: RoomMemberRecord[] = [];
  const stop = createPoller(
    async () => {
      const [{ requests, history }, version] = await Promise.all([
        listJoinRequestsFull(validRoomId, options?.deps),
        getRoomVersion(validRoomId, options?.deps).catch(() => null),
      ]);
      const versionChanged =
        version === null ||
        lastMembersVersion === null ||
        version.membersVersion !== lastMembersVersion;
      if (versionChanged) {
        lastMembers = await listRoomMembers(validRoomId, options?.deps);
        if (version !== null) lastMembersVersion = version.membersVersion;
      }
      if (stopped) return;
      onState({ requests, members: lastMembers, history });
    },
    { intervalMs: 10000, onError }
  );
  return () => {
    stopped = true;
    stop();
  };
}

export interface ApproveJoinRequestDeps {
  readJoinRequestUid?: (roomId: string, requestId: string) => Promise<string | null>;
  listMembers?: (roomId: string) => Promise<RoomMemberRecord[]>;
  allocateDocId?: (collectionPath: string) => string;
  commitBatchOps?: (ops: RoomSettingsBatchOp[]) => Promise<void>;
  // SPEC-CHATAPI-1.0.0 §9 F5: best-effort claim of the new member's
  // icon (join must never fail over an icon — a taken icon just means
  // the member is prompted in-room to pick a free one).
  ensureIconClaim?: (
    roomId: string,
    memberId: string,
    uid: string,
    iconId: string
  ) => Promise<boolean>;
}

export async function approveJoinRequest(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  request: JoinRequestRecord,
  deps: ApproveJoinRequestDeps = {}
): Promise<{ memberId: string }> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code || !creatorToken) {
    throw new Error('رمز إدارة الغرفة مفقود.');
  }
  const validRequestId = request.id.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validRequestId)) {
    throw new Error('طلب الانضمام غير صالح.');
  }

  // Seam path (tests): the whole approval runs client-side as a batch
  // of ops through the injected seams (creator-doc match, REV-B3 icon
  // resolution, best-effort icon claim).
  if (
    deps?.readJoinRequestUid ||
    deps?.listMembers ||
    deps?.allocateDocId ||
    deps?.commitBatchOps ||
    deps?.ensureIconClaim
  ) {
    let requesterUid = request.uid;
    if (!requesterUid && deps.readJoinRequestUid) {
      requesterUid =
        (await deps.readJoinRequestUid(validRoomId, validRequestId)) ?? undefined;
    }
    if (!requesterUid) {
      throw new Error('تعذر تحديد معرف صاحب طلب الدخول.');
    }

    const membersPath = `rooms/${validRoomId}/members`;
    const proofsPath = `rooms/${validRoomId}/creatorProofs`;
    const decisionsPath = `rooms/${validRoomId}/decisions`;
    const historyPath = `rooms/${validRoomId}/memberHistory`;

    let existingMembers: RoomMemberRecord[] = [];
    try {
      existingMembers = deps?.listMembers
        ? await deps.listMembers(validRoomId)
        : await listRoomMembers(validRoomId);
    } catch (listErr) {
      if (!isPermissionDeniedError(listErr)) throw listErr;
    }

    const requestNameLower = request.name.trim().toLowerCase();
    // SPEC-SCR §2.1.6: if the requester already has the creator doc, match
    // THAT doc — never create a second member doc for the same person.
    const existingCreatorMember = existingMembers.find(
      (m) => m.isCreator && m.userId === requesterUid
    );
    const existingUserMember =
      existingCreatorMember ??
      existingMembers.find(
        (m) => !m.isCreator && m.userId === requesterUid
      );
    const unclaimedPreAllowedMatch = !existingUserMember
      ? existingMembers.find(
          (m) =>
            !m.isCreator &&
            !m.userId &&
            m.status === 'approved' &&
            m.name.trim().toLowerCase() === requestNameLower
        )
      : undefined;
    const matchedMember = existingUserMember ?? unclaimedPreAllowedMatch ?? null;

    const allocateDocId =
      deps?.allocateDocId ??
      (() => `local_${Math.random().toString(36).slice(2)}`);
    const commitBatchOps =
      deps?.commitBatchOps ??
      (async () => {
        throw new Error('تعذر تنفيذ الموافقة حالياً.');
      });

    const decisionProofId = allocateDocId(proofsPath);
    const memberProofId = allocateDocId(proofsPath);

    const requestAvatar =
      request.avatarType !== undefined ||
      request.avatarIcon !== undefined ||
      request.avatarUrl !== undefined
        ? normalizeAvatarIdentity({
            avatarType: request.avatarType,
            avatarIcon: request.avatarIcon,
            avatarUrl: request.avatarUrl,
          })
        : null;

    // SPEC-CHATAPI-1.0.0 §9 F5 (REV-B3): the join gate. Approval runs as
    // the creator, who sees the FULL member list — resolve the requested
    // icon against it here, so a join with an already-claimed icon can
    // never create a duplicate. The target member themself is excluded,
    // so a re-approved member keeps their own icon. Exhausted set: keep
    // the requested icon (the member is prompted in-room instead).
    const resolvedAvatar =
      requestAvatar &&
      requestAvatar.avatarType === 'icon' &&
      isPresetAvatarIconId(requestAvatar.avatarIcon)
        ? {
            ...requestAvatar,
            avatarIcon:
              chooseIconForJoin(
                existingMembers.filter((m) => m.id !== matchedMember?.id),
                requestAvatar.avatarIcon
              ) ?? requestAvatar.avatarIcon,
          }
        : requestAvatar;

    const ops: RoomSettingsBatchOp[] = [
      {
        kind: 'set',
        collectionPath: proofsPath,
        docId: decisionProofId,
        data: {
          creatorToken,
          action: 'approve_request',
          targetId: validRequestId,
          ts: '__SERVER_TIMESTAMP__',
        },
      },
    ];

    let targetMemberId: string;
    if (matchedMember) {
      targetMemberId = matchedMember.id;
      ops.push({
        kind: 'set',
        collectionPath: proofsPath,
        docId: memberProofId,
        data: {
          creatorToken,
          action: 'approve_request',
          targetId: matchedMember.id,
          ts: '__SERVER_TIMESTAMP__',
        },
      });
      ops.push({
        kind: 'update',
        collectionPath: membersPath,
        docId: matchedMember.id,
        data: {
          status: 'approved',
          roomCode: code,
          ...(matchedMember.userId ? {} : { userId: requesterUid }),
          ...(resolvedAvatar
            ? {
                avatarType: resolvedAvatar.avatarType,
                avatarIcon: resolvedAvatar.avatarIcon,
                ...(resolvedAvatar.avatarUrl
                  ? { avatarUrl: resolvedAvatar.avatarUrl }
                  : {}),
              }
            : {}),
          proofId: memberProofId,
          updatedAt: '__SERVER_TIMESTAMP__',
        },
      });
      if (matchedMember.status === 'removed') {
        ops.push({
          kind: 'set',
          collectionPath: historyPath,
          docId: allocateDocId(historyPath),
          data: {
            memberId: matchedMember.id,
            memberName: matchedMember.name,
            eventType: 'joined',
            roomCode: code,
            proofId: memberProofId,
            ts: '__SERVER_TIMESTAMP__',
          },
        });
      }
    } else {
      targetMemberId = allocateDocId(membersPath);
      ops.push({
        kind: 'set',
        collectionPath: proofsPath,
        docId: memberProofId,
        data: {
          creatorToken,
          action: 'add_member',
          targetId: targetMemberId,
          ts: '__SERVER_TIMESTAMP__',
        },
      });
      ops.push({
        kind: 'set',
        collectionPath: membersPath,
        docId: targetMemberId,
        data: {
          name: request.name,
          status: 'approved',
          roomCode: code,
          isCreator: false,
          userId: requesterUid,
          ...(resolvedAvatar
            ? {
                avatarType: resolvedAvatar.avatarType,
                avatarIcon: resolvedAvatar.avatarIcon,
                ...(resolvedAvatar.avatarUrl
                  ? { avatarUrl: resolvedAvatar.avatarUrl }
                  : {}),
              }
            : {}),
          proofId: memberProofId,
          createdAt: '__SERVER_TIMESTAMP__',
          updatedAt: '__SERVER_TIMESTAMP__',
        },
      });
      ops.push({
        kind: 'set',
        collectionPath: historyPath,
        docId: allocateDocId(historyPath),
        data: {
          memberId: targetMemberId,
          memberName: request.name,
          eventType: 'joined',
          roomCode: code,
          proofId: memberProofId,
          ts: '__SERVER_TIMESTAMP__',
        },
      });
    }

    ops.push({
      kind: 'set',
      collectionPath: decisionsPath,
      docId: validRequestId,
      data: {
        requestId: validRequestId,
        memberId: targetMemberId,
        name: request.name,
        status: 'approved',
        uid: requesterUid,
        proofId: decisionProofId,
        ts: '__SERVER_TIMESTAMP__',
      },
    });

    await commitBatchOps(ops);
    // SPEC-CHATAPI-1.0.0 §9 F5: claim the new member's (resolved) icon
    // when it is free. Best effort only — a taken icon never fails the
    // approval.
    if (
      resolvedAvatar &&
      resolvedAvatar.avatarType === 'icon' &&
      isPresetAvatarIconId(resolvedAvatar.avatarIcon)
    ) {
      try {
        const claim = deps?.ensureIconClaim ?? ensureIconClaim;
        await claim(validRoomId, targetMemberId, requesterUid, resolvedAvatar.avatarIcon);
      } catch {
        // Best effort — the member is prompted in-room instead.
      }
    }
    return { memberId: targetMemberId };
  }

  // API path: the server approves in one bundle (member + decision +
  // user_rooms row + icon claim).
  requireAuthenticatedUid();
  const payload = await apiFetch(
    `/api/rooms/${validRoomId}/join-requests/${validRequestId}/approve`,
    { method: 'POST', body: {} }
  );
  const memberId = typeof payload.memberId === 'string' ? payload.memberId : '';
  if (!memberId) {
    throw new Error('تعذرت الموافقة على الطلب حالياً.');
  }
  return { memberId };
}

export async function rejectJoinRequest(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  request: JoinRequestRecord
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code || !creatorToken) {
    throw new Error('رمز إدارة الغرفة مفقود.');
  }
  const validRequestId = request.id.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validRequestId)) {
    throw new Error('طلب الانضمام غير صالح.');
  }
  requireAuthenticatedUid();
  await apiFetch(`/api/rooms/${validRoomId}/join-requests/${validRequestId}/reject`, {
    method: 'POST',
    body: {},
  });
}

export async function removeMember(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  member: RoomMemberRecord
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code || !creatorToken) {
    throw new Error('رمز إدارة الغرفة مفقود.');
  }
  const validMemberId = member.id.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validMemberId)) {
    throw new Error('معرّف العضو غير صالح.');
  }
  requireAuthenticatedUid();
  await apiFetch(`/api/rooms/${validRoomId}/members/${validMemberId}/remove`, {
    method: 'POST',
    body: {},
  });
}

// SPEC-LAUNCH-ITEM2 — ban / unban a member (creator only; the server
// enforces it via creatorUid). Same shape as removeMember: the
// creator token is a client-side guard, the uid is the authority.
export async function banMember(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  member: RoomMemberRecord
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code || !creatorToken) {
    throw new Error('رمز إدارة الغرفة مفقود.');
  }
  const validMemberId = member.id.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validMemberId)) {
    throw new Error('معرّف العضو غير صالح.');
  }
  requireAuthenticatedUid();
  await apiFetch(`/api/rooms/${validRoomId}/members/${validMemberId}/ban`, {
    method: 'POST',
    body: {},
  });
}

export async function unbanMember(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  member: RoomMemberRecord
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code || !creatorToken) {
    throw new Error('رمز إدارة الغرفة مفقود.');
  }
  const validMemberId = member.id.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validMemberId)) {
    throw new Error('معرّف العضو غير صالح.');
  }
  requireAuthenticatedUid();
  await apiFetch(`/api/rooms/${validRoomId}/members/${validMemberId}/unban`, {
    method: 'POST',
    body: {},
  });
}

// SPEC-LAUNCH-ITEM2 — message reports. Reasons are a fixed server-side
// enum; the client never sends free-form reasons.
export const REPORT_REASONS = [
  'spam',
  'abuse',
  'inappropriate',
  'other',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  spam: 'إزعاج أو بريد مزعج',
  abuse: 'إساءة أو مضايقة',
  inappropriate: 'محتوى غير لائق',
  other: 'أخرى',
};

export interface RoomReportRecord {
  id: string;
  messageId: string;
  reporterName: string;
  reason: ReportReason;
  details?: string;
  createdAt: Date | null;
}

export async function submitRoomReport(
  roomId: string,
  input: { messageId: string; reason: ReportReason; details?: string }
): Promise<{ reportId: string; alreadyReported?: boolean }> {
  const validRoomId = assertValidRoomId(roomId);
  const messageId = input.messageId.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(messageId)) {
    throw new Error('معرّف الرسالة غير صالح.');
  }
  if (!(REPORT_REASONS as readonly string[]).includes(input.reason)) {
    throw new Error('سبب البلاغ غير صالح.');
  }
  const details = (input.details ?? '').trim();
  if (details.length > 200) {
    throw new Error('يجب ألا تتجاوز ملاحظة البلاغ 200 حرفاً.');
  }
  requireAuthenticatedUid();
  const payload = await apiFetch(`/api/rooms/${validRoomId}/reports`, {
    method: 'POST',
    body: {
      messageId,
      reason: input.reason,
      ...(details ? { details } : {}),
    },
  });
  return {
    reportId: typeof payload.reportId === 'string' ? payload.reportId : '',
    ...(payload.alreadyReported === true
      ? { alreadyReported: true as const }
      : {}),
  };
}

export async function listRoomReports(
  roomId: string
): Promise<RoomReportRecord[]> {
  const validRoomId = assertValidRoomId(roomId);
  requireAuthenticatedUid();
  const payload = await apiFetch(`/api/rooms/${validRoomId}/reports`, {
    method: 'GET',
  });
  const raw = Array.isArray(payload.reports) ? payload.reports : [];
  return raw
    .filter(
      (r): r is Record<string, unknown> =>
        Boolean(r) && typeof r === 'object'
    )
    .map((r) => ({
      id: typeof r.id === 'string' ? r.id : '',
      messageId: typeof r.messageId === 'string' ? r.messageId : '',
      reporterName:
        typeof r.reporterName === 'string' ? r.reporterName : '',
      reason: (
        (REPORT_REASONS as readonly string[]).includes(
          typeof r.reason === 'string' ? r.reason : ''
        )
          ? r.reason
          : 'other'
      ) as ReportReason,
      ...(typeof r.details === 'string' && r.details
        ? { details: r.details }
        : {}),
      createdAt: toDateOrNull(r.createdAt),
    }));
}

export interface HealCreatorDuplicatesDeps {
  allocateDocId?: (collectionPath: string) => string;
  commitBatchOps?: (ops: RoomSettingsBatchOp[]) => Promise<void>;
}

/**
 * Self-heal for the duplicate in SPEC-SCR §2.1.6: when the creator enters,
 * mark every extra non-creator APPROVED doc for the same uid as removed.
 * The server keeps exactly one approved creator member per room, so
 * without injected seams there is nothing to heal client-side any more
 * — the seam path below keeps the old tested behaviour for tests.
 */
export async function healCreatorDuplicateMembers(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  creatorUid: string,
  members: RoomMemberRecord[],
  deps?: HealCreatorDuplicatesDeps
): Promise<{ removedCount: number }> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code || !creatorToken) {
    return { removedCount: 0 };
  }
  const creatorDoc = members.find(
    (m) => m.isCreator && m.userId === creatorUid && m.status === 'approved'
  );
  if (!creatorDoc) {
    return { removedCount: 0 };
  }
  const duplicates = members.filter(
    (m) =>
      m.id !== creatorDoc.id &&
      !m.isCreator &&
      m.userId === creatorUid &&
      m.status === 'approved'
  );
  if (duplicates.length === 0) {
    return { removedCount: 0 };
  }
  if (!deps?.allocateDocId && !deps?.commitBatchOps) {
    // API path: the server never creates the duplicate in the first
    // place; a stale local list is not healed by the client.
    return { removedCount: 0 };
  }
  const allocateDocId =
    deps?.allocateDocId ??
    (() => `local_${Math.random().toString(36).slice(2)}`);
  const commitBatchOps =
    deps?.commitBatchOps ??
    (async () => {
      throw new Error('تعذر تنفيذ الإصلاح حالياً.');
    });

  const membersPath = `rooms/${validRoomId}/members`;
  const proofsPath = `rooms/${validRoomId}/creatorProofs`;
  const historyPath = `rooms/${validRoomId}/memberHistory`;

  const ops: RoomSettingsBatchOp[] = [];
  for (const dup of duplicates) {
    const proofId = allocateDocId(proofsPath);
    ops.push({
      kind: 'set',
      collectionPath: proofsPath,
      docId: proofId,
      data: {
        creatorToken,
        action: 'remove_member',
        targetId: dup.id,
        ts: '__SERVER_TIMESTAMP__',
      },
    });
    ops.push({
      kind: 'update',
      collectionPath: membersPath,
      docId: dup.id,
      data: {
        status: 'removed',
        proofId,
        updatedAt: '__SERVER_TIMESTAMP__',
      },
    });
    ops.push({
      kind: 'set',
      collectionPath: historyPath,
      docId: allocateDocId(historyPath),
      data: {
        memberId: dup.id,
        memberName: dup.name,
        eventType: 'removed',
        roomCode: code,
        proofId,
        ts: '__SERVER_TIMESTAMP__',
      },
    });
  }

  await commitBatchOps(ops);
  return { removedCount: duplicates.length };
}

// --- Room settings ---------------------------------------------------------------

export interface UpdateRoomSettingsInput {
  roomId: string;
  oldCode: string;
  creatorToken: string;
  name: string;
  description?: string;
  code: string;
  creatorUidOverride?: string | null;
  skipCallerRoomSync?: boolean;
  ranks?: Record<string, unknown>;
}

export interface UpdateRoomSettingsResult {
  roomId: string;
  name: string;
  description: string | null;
  code: string;
  creatorMemberId: string;
  creatorName: string;
}

// Kept (typed, no Firestore) for the old RoomSettingsDeps seams — the
// server performs the fan-out in one bundle now.
export type SyncSubcollectionName =
  | 'joinRequests'
  | 'memberHistory'
  | 'messages'
  | 'presence';

export interface SubcollectionCodeDoc {
  subcollection: SyncSubcollectionName;
  id: string;
  roomCode: string;
}

export interface RoomDocMeta {
  name?: string;
  description?: string | null;
  code: string;
  creatorUid?: string | null;
}

export interface RoomSettingsBatchOp {
  kind: 'set' | 'update';
  collectionPath: string;
  docId?: string;
  data: Record<string, unknown>;
}

export interface RoomSettingsDeps {
  getCallerUid?: () => string;
  readCreatorUserRoom?: (
    uid: string,
    roomId: string
  ) => Promise<{ exists: boolean; roomCode?: string } | null>;
  readRoomDoc?: (roomId: string) => Promise<RoomDocMeta | null>;
  listAllMembers?: (roomId: string) => Promise<RoomMemberRecord[] | null>;
  verifyMembersByCode?: (
    roomId: string,
    code: string
  ) => Promise<RoomMemberRecord[]>;
  collectSubcollectionCodeDocs?: (
    roomId: string,
    sub: SyncSubcollectionName,
    oldCode: string,
    newCode: string
  ) => Promise<SubcollectionCodeDoc[]>;
  allocateDocId?: (collectionPath: string) => string;
  commitBatchOps?: (ops: RoomSettingsBatchOp[]) => Promise<void>;
  saveLocalCreatorSession?: (session: CreatorRoomSession) => void;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
}

export async function updateRoomSettings(
  input: UpdateRoomSettingsInput,
  deps: RoomSettingsDeps = {}
): Promise<UpdateRoomSettingsResult> {
  const validRoomId = assertValidRoomId(input.roomId);
  const oldCode = normalizeRoomCode(input.oldCode);
  const newCode = normalizeRoomCode(input.code);
  const name = input.name.trim();
  const description = input.description?.trim() ?? '';
  const creatorToken = input.creatorToken.trim();
  void oldCode;
  void creatorToken;

  if (
    name.length < ROOM_CONSTRAINTS.nameMinLength ||
    name.length > ROOM_CONSTRAINTS.nameMaxLength
  ) {
    throw new Error(
      `يجب أن يكون اسم الغرفة بين ${ROOM_CONSTRAINTS.nameMinLength} و${ROOM_CONSTRAINTS.nameMaxLength} حرفاً.`
    );
  }
  if (description.length > ROOM_CONSTRAINTS.descriptionMaxLength) {
    throw new Error(
      `يجب ألا يتجاوز وصف الغرفة ${ROOM_CONSTRAINTS.descriptionMaxLength} حرفاً.`
    );
  }
  if (
    newCode.length < ROOM_CONSTRAINTS.codeMinLength ||
    newCode.length > ROOM_CONSTRAINTS.codeMaxLength
  ) {
    throw new Error(
      `يجب أن يكون رمز الدخول بين ${ROOM_CONSTRAINTS.codeMinLength} و${ROOM_CONSTRAINTS.codeMaxLength} حرفاً.`
    );
  }
  requireAuth(deps);
  // Stale-oldCode guard (the old client re-read the live code before
  // saving; the server does not take an oldCode): if the code the page
  // loaded no longer verifies, stop before the save splits the room.
  if (oldCode) {
    try {
      await apiFetch(`/api/rooms/${validRoomId}/verify-code`, {
        method: 'POST',
        body: { code: oldCode },
        fetchImpl: deps.fetchImpl,
        getIdToken: deps.getIdToken,
      });
    } catch {
      throw new Error(
        `تغيّر الرمز الفعلي للغرفة بدلاً من الرمز المخزن (${oldCode}). تم إيقاف الحفظ لتجنب انقسام الغرفة؛ أعد تحميل الصفحة أو استخدم «إصلاح رمز الغرفة».`
      );
    }
  }
  // The server fans the new name/code out to every member entry in
  // the same bundle (the old client did that by hand, 400 docs at a
  // time, with rollback on failure).
  const payload = await apiFetch(`/api/rooms/${validRoomId}/settings`, {
    method: 'PATCH',
    body: {
      name,
      description,
      code: newCode,
      ...(input.ranks !== undefined ? { ranks: input.ranks } : {}),
    },
    fetchImpl: deps.fetchImpl,
    getIdToken: deps.getIdToken,
  });
  const room = (payload.room ?? {}) as Record<string, unknown>;
  return {
    roomId: validRoomId,
    name: typeof room.name === 'string' ? room.name : name,
    description:
      typeof room.description === 'string' ? room.description : description,
    code: typeof room.code === 'string' ? room.code : newCode,
    creatorMemberId: '',
    creatorName: name,
  };
}

export interface RepairRoomCodeInput {
  roomId: string;
  creatorToken: string;
  fallbackCode?: string;
  creatorUidOverride?: string | null;
  skipCallerRoomSync?: boolean;
  extraCandidateCodes?: string[];
}

export interface RepairRoomCodeResult {
  roomId: string;
  code: string;
  updatedMembersCount: number;
  updatedRecordsCount: number;
  totalMembersCount: number;
}


export interface RepairRoomCodeDeps {
  getCallerUid?: () => string;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
  readRoomDoc?: (roomId: string) => Promise<RoomDocMeta | null>;
  readCreatorUserRoom?: (
    uid: string,
    roomId: string
  ) => Promise<{ exists: boolean; roomCode?: string; memberId?: string; memberName?: string; roomName?: string } | null>;
  listAllMembers?: (roomId: string) => Promise<RoomMemberRecord[]>;
  listSubcollectionDocs?: (
    roomId: string,
    sub: SyncSubcollectionName,
    candidateCodes: string[]
  ) => Promise<SubcollectionCodeDoc[]>;
  allocateDocId?: (collectionPath: string) => string;
  commitBatchOps?: (ops: RoomSettingsBatchOp[]) => Promise<void>;
  saveLocalCreatorSession?: (session: CreatorRoomSession) => void;
}

// The server fans the code out to every member entry when the code
// changes, so a client-side repair is no longer needed — kept as a
// confirming call (it verifies the code still matches the room).
// The server fans the code out to every member entry when the code
// changes, so a client-side repair is no longer needed — this call
// confirms which code is live (trying the fallback and the extra
// candidates in order) and reports the member count.
export async function repairRoomCodeSync(
  input: RepairRoomCodeInput,
  deps?: RepairRoomCodeDeps
): Promise<RepairRoomCodeResult> {
  const validRoomId = assertValidRoomId(input.roomId);
  const creatorToken = input.creatorToken.trim();
  if (!creatorToken) {
    throw new Error('رمز إدارة الغرفة مفقود.');
  }
  requireAuth(deps);
  const candidates = [
    ...(input.fallbackCode ? [normalizeRoomCode(input.fallbackCode)] : []),
    ...((input.extraCandidateCodes ?? []).map((c) => normalizeRoomCode(c))),
  ].filter((c) => c.length > 0);
  let liveCode = '';
  for (const candidate of candidates) {
    try {
      await apiFetch(`/api/rooms/${validRoomId}/verify-code`, {
        method: 'POST',
        body: { code: candidate },
        fetchImpl: deps?.fetchImpl,
        getIdToken: deps?.getIdToken,
      });
      liveCode = candidate;
      break;
    } catch {
      // Try the next candidate.
    }
  }
  if (!liveCode) {
    throw new Error('الرمز غير صحيح');
  }
  let totalMembersCount = 0;
  try {
    totalMembersCount = (
      await listRoomMembers(validRoomId, {
        fetchImpl: deps?.fetchImpl,
        getIdToken: deps?.getIdToken,
      })
    ).length;
  } catch {
    totalMembersCount = 0;
  }
  return {
    roomId: validRoomId,
    code: liveCode,
    updatedMembersCount: 0,
    updatedRecordsCount: 0,
    totalMembersCount,
  };
}

// --- Messages ----------------------------------------------------------------------

export function sortMessagesChronologically(
  messages: RoomMessageRecord[]
): RoomMessageRecord[] {
  return [...messages].sort((a, b) => {
    // Pending (null) timestamps sort LAST — a message still being
    // written never jumps above delivered history.
    const aTime = a.ts ? a.ts.getTime() : Number.POSITIVE_INFINITY;
    const bTime = b.ts ? b.ts.getTime() : Number.POSITIVE_INFINITY;
    if (aTime !== bTime) return aTime - bTime;
    return a.id.localeCompare(b.id);
  });
}

export async function fetchRoomMessages(
  roomId: string,
  deps?: RoomMessagesApiDeps
): Promise<RoomMessageRecord[]> {
  const validRoomId = assertValidRoomId(roomId);
  // Full history in pages of 100 via the cursor API (the old Firestore
  // read had no limit either). The first page is the newest 100; older
  // pages are fetched until the cursor is exhausted.
  let page = await fetchRoomMessagesPage(validRoomId, { limit: 100 }, deps);
  const all = [...page.messages];
  while (page.hasMore && page.nextCursor) {
    page = await fetchRoomMessagesPage(
      validRoomId,
      {
        limit: 100,
        after: page.nextCursor,
      },
      deps
    );
    all.push(...page.messages);
  }
  return sortMessagesChronologically(all.map(mapApiMessage));
}

// Member-messages panel: one member's messages, newest first, via the
// server senderUid filter (membership enforced server-side).
export async function fetchRoomMemberMessages(
  roomId: string,
  senderUid: string,
  deps?: RoomMessagesApiDeps
): Promise<RoomMessageRecord[]> {
  const validRoomId = assertValidRoomId(roomId);
  const page = await fetchRoomMessagesPage(
    validRoomId,
    { limit: 100, senderUid },
    deps
  );
  return page.messages.map(mapApiMessage);
}

// SPEC-TYPING-1.0.0 §3.3: one typing entry — member + server-resolved
// name + expiry. No text ever.
export interface RoomTypingEntry {
  memberId: string;
  name: string;
  typingUntil: string | null;
}

// GET /api/rooms/{id}/version (SPEC-D1 §6.3/§7.1): 1 row + the KV
// pointer — the cheap poll that tells the page whether the member
// list changed. Drives the members re-fetch; never polled blind.
export interface RoomVersion {
  roomId: string;
  membersVersion: number;
  // F-QA2-1: bumped on every message mutation (send/edit/delete).
  messagesVersion: number;
  latestMessageId: string | null;
  latestMessageTs: string | null;
  // SPEC-TYPING-1.0.0 §3.3: who is typing now (always present,
  // possibly empty) — rides the same 5 s version tick.
  typing: RoomTypingEntry[];
  // Chat modes (0012): rides the version tick.
  chatMode: 'normal' | 'vip';
  vipSpeakers: string[];
  // VIP auto-expiry (0014): ISO end time while VIP is active, else null.
  vipUntil: string | null;
  // Room tasks (0015): designated task source uid (null = off) and
  // the caller's pending-task count for the «مهامي» badge.
  taskSourceUid: string | null;
  memberMessageLimits: Record<string, number>;
  memberLimitExemptUids: string[];
  myPendingTaskCount: number;
}

export async function updateRoomChatMode(
  roomId: string,
  chatMode: 'normal' | 'vip',
  vipSpeakers: string[],
  deps?: ApiFetchDeps
): Promise<{ vipUntil: string | null }> {
  const validRoomId = assertValidRoomId(roomId);
  requireAuth(deps);
  const payload = await apiFetch(`/api/rooms/${validRoomId}/settings`, {
    method: 'PATCH',
    body: { chatMode, vipSpeakers },
    ...deps,
  });
  return { vipUntil: typeof payload.vipUntil === 'string' ? payload.vipUntil : null };
}

// --- Room tasks (0015) -------------------------------------------------------
// The creator designates a task source; that member's @mentions
// become tasks for the mentioned members. «مهامي» lists the
// caller's tasks; the creator and the task source also get every
// task with its completion status (allTasks, null for others).

export interface RoomTaskRecord {
  id: string;
  messageId: string;
  sourceUid: string;
  sourceName: string;
  assigneeUid: string;
  assigneeName: string;
  text: string;
  status: 'pending' | 'pending_review' | 'done';
  createdAt: Date | null;
  doneAt: Date | null;
  reviewRequestedAt: Date | null;
  reviewedAt: Date | null;
}

export interface RoomTasksResult {
  taskSourceUid: string | null;
  isCreator: boolean;
  isTaskSource: boolean;
  myTasks: RoomTaskRecord[];
  myPendingCount: number;
  reviewPendingCount: number;
  allTasks: RoomTaskRecord[] | null;
}

function roomTaskFromPayload(raw: unknown): RoomTaskRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  return {
    id: r.id,
    messageId: typeof r.messageId === 'string' ? r.messageId : '',
    sourceUid: typeof r.sourceUid === 'string' ? r.sourceUid : '',
    sourceName: typeof r.sourceName === 'string' ? r.sourceName : '',
    assigneeUid: typeof r.assigneeUid === 'string' ? r.assigneeUid : '',
    assigneeName: typeof r.assigneeName === 'string' ? r.assigneeName : '',
    text: typeof r.text === 'string' ? r.text : '',
    status:
      r.status === 'done'
        ? 'done'
        : r.status === 'pending_review'
          ? 'pending_review'
          : 'pending',
    createdAt: toDateOrNull(r.createdAt),
    doneAt: r.status === 'done' ? toDateOrNull(r.doneAt) : null,
    reviewRequestedAt: toDateOrNull(r.reviewRequestedAt),
    reviewedAt: toDateOrNull(r.reviewedAt),
  };
}

function roomTaskListFromPayload(raw: unknown): RoomTaskRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(roomTaskFromPayload)
    .filter((t): t is RoomTaskRecord => t !== null);
}

export async function listRoomTasks(
  roomId: string,
  deps?: ApiFetchDeps
): Promise<RoomTasksResult> {
  const validRoomId = assertValidRoomId(roomId);
  requireAuth(deps);
  const payload = await apiFetch(`/api/rooms/${validRoomId}/tasks`, {
    method: 'GET',
    ...deps,
  });
  return {
    taskSourceUid:
      typeof payload.taskSourceUid === 'string' && payload.taskSourceUid
        ? payload.taskSourceUid
        : null,
    isCreator: payload.isCreator === true,
    isTaskSource: payload.isTaskSource === true,
    myTasks: roomTaskListFromPayload(payload.myTasks),
    myPendingCount:
      typeof payload.myPendingCount === 'number' ? payload.myPendingCount : 0,
    reviewPendingCount:
      typeof payload.reviewPendingCount === 'number'
        ? payload.reviewPendingCount
        : 0,
    allTasks: Array.isArray(payload.allTasks)
      ? roomTaskListFromPayload(payload.allTasks)
      : null,
  };
}

export async function setRoomTaskStatus(
  roomId: string,
  taskId: string,
  status: 'done' | 'pending' | 'pending_review',
  deps?: ApiFetchDeps
): Promise<RoomTaskRecord> {
  const validRoomId = assertValidRoomId(roomId);
  const validTaskId = taskId.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validTaskId)) {
    throw new Error('معرّف المهمة غير صالح.');
  }
  requireAuth(deps);
  const payload = await apiFetch(
    `/api/rooms/${validRoomId}/tasks/${validTaskId}`,
    { method: 'PATCH', body: { status }, ...deps }
  );
  const task = roomTaskFromPayload(payload.task);
  if (!task) throw new Error('تعذر تحديث المهمة حالياً.');
  return task;
}

// Task source only (server-enforced): edit the task text.
export async function updateRoomTaskText(
  roomId: string,
  taskId: string,
  text: string,
  deps?: ApiFetchDeps
): Promise<RoomTaskRecord> {
  const validRoomId = assertValidRoomId(roomId);
  const validTaskId = taskId.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validTaskId)) {
    throw new Error('معرّف المهمة غير صالح.');
  }
  requireAuth(deps);
  const payload = await apiFetch(
    `/api/rooms/${validRoomId}/tasks/${validTaskId}`,
    { method: 'PATCH', body: { text }, ...deps }
  );
  const task = roomTaskFromPayload(payload.task);
  if (!task) throw new Error('تعذر تحديث المهمة حالياً.');
  return task;
}

// Creator only (server-enforced): designate/clear the task source.
export async function updateRoomTaskSource(
  roomId: string,
  taskSourceUid: string | null,
  deps?: ApiFetchDeps
): Promise<{ taskSourceUid: string | null }> {
  const validRoomId = assertValidRoomId(roomId);
  requireAuth(deps);
  const payload = await apiFetch(`/api/rooms/${validRoomId}/settings`, {
    method: 'PATCH',
    body: { taskSourceUid },
    ...deps,
  });
  return {
    taskSourceUid:
      typeof payload.taskSourceUid === 'string' && payload.taskSourceUid
        ? payload.taskSourceUid
        : null,
  };
}

export async function updateRoomBudgetDistribution(
  roomId: string,
  memberMessageLimits: Record<string, number>,
  memberLimitExemptUids: string[],
  deps?: ApiFetchDeps
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  requireAuth(deps);
  await apiFetch(`/api/rooms/${validRoomId}/settings`, {
    method: 'PATCH',
    body: { memberMessageLimits, memberLimitExemptUids },
    ...deps,
  });
}

export async function getRoomVersion(
  roomId: string,
  deps?: ApiFetchDeps
): Promise<RoomVersion> {
  const validRoomId = assertValidRoomId(roomId);
  requireAuth(deps);
  const payload = await apiFetch(`/api/rooms/${validRoomId}/version`, {
    ...deps,
  });
  return {
    roomId: validRoomId,
    membersVersion:
      typeof payload.membersVersion === 'number' ? payload.membersVersion : 0,
    // F-QA2-1: older servers omit it — 0 means "no mutation seen".
    messagesVersion:
      typeof payload.messagesVersion === 'number' ? payload.messagesVersion : 0,
    latestMessageId:
      typeof payload.latestMessageId === 'string'
        ? payload.latestMessageId
        : null,
    latestMessageTs:
      typeof payload.latestMessageTs === 'string'
        ? payload.latestMessageTs
        : null,
    // SPEC-TYPING-1.0.0 §3.3: older servers omit it — [] means "nobody typing".
    chatMode: payload.chatMode === 'vip' ? 'vip' : 'normal',
    vipSpeakers: Array.isArray(payload.vipSpeakers)
      ? (payload.vipSpeakers as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    vipUntil: typeof payload.vipUntil === 'string' ? payload.vipUntil : null,
    // Room tasks (0015): older servers omit both — null/0 = off/none.
    taskSourceUid:
      typeof payload.taskSourceUid === 'string' && payload.taskSourceUid
        ? payload.taskSourceUid
        : null,
    memberMessageLimits: payload.memberMessageLimits && typeof payload.memberMessageLimits === 'object' && !Array.isArray(payload.memberMessageLimits) ? payload.memberMessageLimits as Record<string, number> : {},
    memberLimitExemptUids: Array.isArray(payload.memberLimitExemptUids) ? (payload.memberLimitExemptUids as unknown[]).filter((x): x is string => typeof x === 'string') : [],
    myPendingTaskCount:
      typeof payload.myPendingTaskCount === 'number'
        ? payload.myPendingTaskCount
        : 0,
    typing: Array.isArray(payload.typing)
      ? (payload.typing as Record<string, unknown>[])
          .filter((t) => typeof t.memberId === 'string')
          .map((t) => ({
            memberId: t.memberId as string,
            name: typeof t.name === 'string' ? t.name : '',
            typingUntil:
              typeof t.typingUntil === 'string' ? t.typingUntil : null,
          }))
      : [],
  };
}


// Msgload fix — last-50 cache: entering a room paints instantly from
// localStorage instead of an empty list + red banner while the first
// request fights a 2G+VPN link. Cache is per room, best-effort only.
const MESSAGE_CACHE_PREFIX = 'room-messages-cache:v1:';
const MESSAGE_CACHE_MAX = 50;

export function readCachedRoomMessages(roomId: string): RoomMessageRecord[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(MESSAGE_CACHE_PREFIX + roomId);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is Record<string, unknown> =>
          !!m && typeof m === 'object' && typeof m.id === 'string'
      )
      .map((m) => ({
        ...(m as unknown as RoomMessageRecord),
        ts: typeof m.ts === 'string' ? new Date(m.ts) : null,
      }));
  } catch {
    return [];
  }
}

export function writeCachedRoomMessages(
  roomId: string,
  messages: RoomMessageRecord[]
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const tail = sortMessagesChronologically(messages).slice(-MESSAGE_CACHE_MAX);
    localStorage.setItem(
      MESSAGE_CACHE_PREFIX + roomId,
      JSON.stringify(
        tail.map((m) => ({ ...m, ts: m.ts ? m.ts.toISOString() : null }))
      )
    );
  } catch {
    // Quota/private mode: cache is an optimisation, never an error.
  }
}

async function fetchLatestRoomMessages(
  roomId: string,
  deps?: RoomMessagesApiDeps
): Promise<RoomMessageRecord[]> {
  const page = await fetchRoomMessagesPage(
    roomId,
    { limit: 100, latest: true },
    deps
  );
  return sortMessagesChronologically(page.messages.map(mapApiMessage));
}

export function subscribeRoomMessages(
  roomId: string,
  roomCode: string,
  onMessages: (messages: RoomMessageRecord[]) => void,
  onError?: (error: Error) => void,
  options?: {
    deps?: RoomMessagesApiDeps;
    // B2: the version endpoint rides this same 5 s tick (§7.1) — the
    // page re-fetches members only when membersVersion changes.
    onVersion?: (version: RoomVersion) => void;
  }
): () => void {
  const validRoomId = assertValidRoomId(roomId);
  void normalizeRoomCode(roomCode);
  // §7.2: 5 s poll on the same tick as the version check. The
  // version endpoint tells the page whether anything changed; this
  // wrapper polls new messages directly (cursor-based) and merges
  // them into the running list.
  let stopped = false;
  let loaded: RoomMessageRecord[] = readCachedRoomMessages(validRoomId);
  let firstLoad = true;
  const emit = () => {
    if (stopped) return;
    const sorted = sortMessagesChronologically(loaded);
    writeCachedRoomMessages(validRoomId, sorted);
    onMessages(sorted);
  };
  // No synchronous cache emit: RoomPage seeds its state from the
  // cache for instant paint; here the cache only backs the cursor /
  // dedupe until the first network page replaces it.
  // F-QA2-1: the last messagesVersion seen on the version tick. The
  // first tick only establishes the baseline — the first load already
  // fetched the full page.
  let lastMessagesVersion: number | null = null;
  const stop = createPoller(
    async () => {
      // Did this tick already reload the full history (first load or
      // B1 400 recovery)? Then the version block below must not
      // re-fetch it a second time in the same tick.
      let fullRefreshedThisTick = false;
      if (firstLoad) {
        // Msgload fix: ONE request for the newest 100. The old first
        // load paged the ENTIRE history from the oldest message
        // (100/page, sequential) and emitted nothing until the last
        // page — on 2G+VPN any 429/timeout mid-way discarded all
        // progress and the next tick restarted from page one, hence
        // empty + banner repeatedly before success.
        loaded = await fetchLatestRoomMessages(validRoomId, options?.deps);
        firstLoad = false;
        fullRefreshedThisTick = true;
        emit();
      } else {
        const latest = loaded[loaded.length - 1];
        try {
          const page = await pollNewRoomMessages(
            validRoomId,
            latest ? latest.id : null,
            options?.deps
          );
          if (page.messages.length > 0 && !stopped) {
            const known = new Set(loaded.map((m) => m.id));
            loaded = [
              ...loaded,
              ...page.messages.map(mapApiMessage).filter((m) => !known.has(m.id)),
            ];
            emit();
          }
        } catch (err) {
          // B1 (§7.2.5): the cursor died — the newest message was
          // deleted, so the server 400s it. Never retry the dead
          // cursor: fall back to a full first page and resume polling
          // from the surviving history.
          if (err instanceof ApiError && err.status === 400) {
            loaded = await fetchLatestRoomMessages(validRoomId, options?.deps);
            firstLoad = false;
            fullRefreshedThisTick = true;
            emit();
          } else {
            throw err;
          }
        }
      }
      // B2: version rides the same tick. Best-effort — a version
      // failure must never stall message polling (the poller counts
      // only message failures).
      if (options?.onVersion) {
        try {
          const version = await getRoomVersion(
            validRoomId,
            options?.deps
              ? {
                  fetchImpl: options.deps.fetchImpl,
                  getIdToken: options.deps.authToken,
                }
              : undefined
          );
          if (!stopped) options.onVersion(version);
          // F-QA2-1: a messagesVersion change means the visible
          // history changed without a new message (an old message was
          // edited or a non-newest one deleted) — the cursor poll
          // cannot see it. Re-fetch the full first page so the ghost
          // disappears. The baseline is only advanced AFTER a
          // successful re-fetch, so a failed re-fetch retries next
          // tick instead of stranding the ghost.
          if (lastMessagesVersion === null) {
            lastMessagesVersion = version.messagesVersion;
          } else if (version.messagesVersion !== lastMessagesVersion) {
            if (!fullRefreshedThisTick) {
              loaded = await fetchLatestRoomMessages(validRoomId, options?.deps);
              firstLoad = false;
              emit();
            }
            lastMessagesVersion = version.messagesVersion;
          }
        } catch {
          // Members/messages staleness for one tick is tolerable.
        }
      }
    },
    {
      intervalMs: 5000,
      // Msgload fix: onError used to fire on the FIRST failed tick,
      // flashing the red banner while retries were still coming.
      // Route it through onQuietError (3 consecutive failures);
      // cached/last-good messages stay on screen meanwhile.
      onQuietError: onError,
      backoffOnError: true,
      maxIntervalMs: 30_000,
    }
  );
  return () => {
    stopped = true;
    stop();
  };
}

export interface SendRoomMessageDeps {
  getSenderUid?: () => string;
  writeMessageDoc?: (
    roomId: string,
    payload: Record<string, unknown>
  ) => Promise<string>;
  // SPEC-ROOMUX R3.1: verifies the reply target exists in THIS room.
  readMessage?: (
    roomId: string,
    messageId: string
  ) => Promise<RoomMessageRecord | null>;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
}

export async function sendRoomMessage(
  roomId: string,
  roomCode: string,
  input: SendMessageInput,
  deps: SendRoomMessageDeps = {}
): Promise<{ messageId: string }> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  const senderName = input.senderName.trim();
  const memberId = input.memberId.trim();
  const text = (input.text ?? '').trim();

  if (
    code.length < MESSAGE_CONSTRAINTS.codeMinLength ||
    code.length > MESSAGE_CONSTRAINTS.codeMaxLength
  ) {
    throw new Error('رمز الدخول غير صالح.');
  }
  if (
    senderName.length < MESSAGE_CONSTRAINTS.senderNameMinLength ||
    senderName.length > MESSAGE_CONSTRAINTS.senderNameMaxLength
  ) {
    throw new Error(
      `يجب أن يكون اسم المرسل بين ${MESSAGE_CONSTRAINTS.senderNameMinLength} و${MESSAGE_CONSTRAINTS.senderNameMaxLength} حرفاً.`
    );
  }
  if (!memberId || !ROOM_CONSTRAINTS.idPattern.test(memberId)) {
    throw new Error('معرّف العضوية غير صالح.');
  }
  if (text.length > MESSAGE_CONSTRAINTS.textMaxLength) {
    throw new Error(
      `الرسالة يجب ألا تتجاوز ${MESSAGE_CONSTRAINTS.textMaxLength} حرفاً.`
    );
  }

  const hasAnyMediaInput =
    input.mediaType !== undefined ||
    input.mediaUrl !== undefined ||
    input.mediaThumbUrl !== undefined ||
    input.mediaDurationSec !== undefined;

  let mediaFields: {
    mediaType: RoomMediaType;
    mediaUrl: string;
    mediaThumbUrl?: string;
    mediaDurationSec?: number;
  } | null = null;

  if (hasAnyMediaInput) {
    if (
      input.mediaType !== 'image' &&
      input.mediaType !== 'video' &&
      input.mediaType !== 'audio'
    ) {
      throw new Error('نوع الوسائط غير مدعوم (image أو video أو audio فقط).');
    }
    const safeUrl = sanitizeRoomMediaUrl(input.mediaUrl);
    if (!safeUrl) {
      throw new Error('رابط الوسائط غير صالح (يجب أن يكون من تخزين المنصة عبر https://).');
    }
    let safeThumbUrl: string | undefined;
    if (input.mediaThumbUrl !== undefined) {
      if (input.mediaType !== 'video') {
        throw new Error('صورة المعاينة متاحة لرسائل الفيديو فقط.');
      }
      safeThumbUrl = sanitizeRoomMediaUrl(input.mediaThumbUrl);
      if (!safeThumbUrl) {
        throw new Error('رابط صورة المعاينة غير صالح (يجب أن يكون من تخزين المنصة عبر https://).');
      }
    }
    let mediaDurationSec: number | undefined;
    if (input.mediaDurationSec !== undefined) {
      if (input.mediaType !== 'audio') {
        throw new Error('مدة الصوت متاحة للرسائل الصوتية فقط.');
      }
      if (
        typeof input.mediaDurationSec !== 'number' ||
        !Number.isFinite(input.mediaDurationSec) ||
        input.mediaDurationSec <= 0 ||
        input.mediaDurationSec > 120
      ) {
        throw new Error('مدة الرسالة الصوتية غير صالحة (الحد الأقصى دقيقتان).');
      }
      mediaDurationSec = input.mediaDurationSec;
    }
    mediaFields = {
      mediaType: input.mediaType,
      mediaUrl: safeUrl,
      ...(safeThumbUrl ? { mediaThumbUrl: safeThumbUrl } : {}),
      ...(mediaDurationSec !== undefined ? { mediaDurationSec } : {}),
    };
  }

  if (!text && !mediaFields) {
    throw new Error('يرجى كتابة نص الرسالة أو إرفاق صورة أو فيديو.');
  }

  // SPEC-ROOMUX R3.1: a reply quotes its direct target only, by id. The
  // lookup is scoped to THIS room — an id from another room reads as
  // missing. A 'denied' read skips the friendly check — the server is
  // the backstop.
  let replyToMessageId: string | undefined;
  if (input.replyToMessageId !== undefined) {
    const targetId = input.replyToMessageId.trim();
    if (!ROOM_CONSTRAINTS.idPattern.test(targetId)) {
      throw new Error('معرّف الرسالة المقتبسة غير صالح.');
    }
    const target = await tryReadMessageRecord(validRoomId, targetId, deps);
    if (target.status === 'missing') {
      throw new Error('الرسالة المقتبسة غير موجودة.');
    }
    replyToMessageId = targetId;
  }

  const hasSenderAvatar =
    input.senderAvatarType !== undefined ||
    input.senderAvatarIcon !== undefined ||
    input.senderAvatarUrl !== undefined;
  const senderAvatar = hasSenderAvatar
    ? normalizeAvatarIdentity({
        avatarType: input.senderAvatarType,
        avatarIcon: input.senderAvatarIcon,
        avatarUrl: input.senderAvatarUrl,
      })
    : null;

  const senderUid = deps?.getSenderUid
    ? deps.getSenderUid()
    : requireAuthenticatedUid();

  // SPEC-CHATAPI-1.0.0 §9 F3: explicit resolved mentions win; otherwise
  // resolve @-tokens from the given candidates (username first,
  // display name fallback, never the sender, approved only, max 10).
  let mentions: string[] = [];
  if (input.mentions !== undefined) {
    if (
      !Array.isArray(input.mentions) ||
      input.mentions.length > MAX_MENTIONS_PER_MESSAGE ||
      input.mentions.some(
        (m) =>
          typeof m !== 'string' ||
          !ROOM_CONSTRAINTS.idPattern.test(m) ||
          m === senderUid
      )
    ) {
      throw new Error('قائمة الذكر غير صالحة.');
    }
    mentions = [...new Set(input.mentions)];
  } else if (input.mentionCandidates) {
    mentions = resolveMentions(text, input.mentionCandidates, senderUid);
  }

  // Seam path (tests): the caller writes the doc through the injected
  // seam and the payload keeps its Firestore shape (sender fields,
  // roomCode, ts) so the old payload assertions still hold.
  if (deps?.writeMessageDoc) {
    const payload: Record<string, unknown> = {
      senderName,
      memberId,
      senderUid,
      ...(senderAvatar
        ? {
            senderAvatarType: senderAvatar.avatarType,
            senderAvatarIcon: senderAvatar.avatarIcon,
            ...(senderAvatar.avatarUrl
              ? { senderAvatarUrl: senderAvatar.avatarUrl }
              : {}),
          }
        : {}),
      ...(text ? { text } : {}),
      ...(mediaFields ? mediaFields : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
      roomCode: code,
      ts: new Date(),
    };
    const messageId = await deps.writeMessageDoc(validRoomId, payload);
    return { messageId };
  }

  // API path: the server is the authority for identity — only the
  // content travels (text, media, reply target, mentions).
  const payload = await apiFetch('/api/room-messages', {
    method: 'POST',
    body: {
      roomId: validRoomId,
      text,
      ...(mediaFields ? mediaFields : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
    },
    fetchImpl: deps.fetchImpl,
    getIdToken: deps.getIdToken,
  });
  if (!payload.message || typeof payload.message !== 'object') {
    throw new Error('تعذر إرسال الرسالة حالياً.');
  }
  return { messageId: (payload.message as ApiRoomMessage).id };
}

export interface EditOwnMessageDeps {
  getUid?: () => string;
  readMessage?: (
    roomId: string,
    messageId: string
  ) => Promise<RoomMessageRecord | null>;
  updateMessage?: (
    roomId: string,
    messageId: string,
    patch: { text: string; edited: true; mentions?: string[] }
  ) => Promise<void>;
  // SPEC-CHATAPI-1.0.0 §9 F3: when given, the edit recomputes mentions
  // from the new text (an edit that removes the @ clears the mention).
  mentionCandidates?: MentionCandidate[];
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
}

// SPEC-ROOMUX R3.1: edit your own message's text only. The patch writes
// exactly { text, edited: true } — senderUid, ts, memberId and every
// other field are never written. A 'denied' read (plain member, see
// tryReadMessageRecord) skips the friendly ownership check; the server
// enforces it.
export async function editOwnMessage(
  roomId: string,
  roomCode: string,
  messageId: string,
  input: { text: string; mentions?: string[] },
  deps: EditOwnMessageDeps = {}
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  const trimmedMessageId = messageId.trim();
  const text = input.text.trim();

  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  if (!ROOM_CONSTRAINTS.idPattern.test(trimmedMessageId)) {
    throw new Error('معرّف الرسالة غير صالح.');
  }
  if (!text) {
    throw new Error('نص الرسالة غير صالح.');
  }
  if (text.length > MESSAGE_CONSTRAINTS.textMaxLength) {
    throw new Error(
      `الرسالة يجب ألا تتجاوز ${MESSAGE_CONSTRAINTS.textMaxLength} حرفاً.`
    );
  }

  const uid = deps?.getUid ? deps.getUid() : requireAuthenticatedUid();

  const patch: { text: string; edited: true; mentions?: string[] } = {
    text,
    edited: true as const,
  };
  // SPEC-CHATAPI-1.0.0 §9 F3: the edit recomputes mentions from the new
  // text — explicit mentions win, candidates resolve, neither given
  // means the patch stays exactly { text, edited } as before.
  if (input.mentions !== undefined) {
    if (
      !Array.isArray(input.mentions) ||
      input.mentions.length > MAX_MENTIONS_PER_MESSAGE ||
      input.mentions.some(
        (m) =>
          typeof m !== 'string' ||
          !ROOM_CONSTRAINTS.idPattern.test(m) ||
          m === uid
      )
    ) {
      throw new Error('قائمة الذكر غير صالحة.');
    }
    patch.mentions = [...new Set(input.mentions)];
  } else if (deps?.mentionCandidates) {
    patch.mentions = resolveMentions(text, deps.mentionCandidates, uid);
  }

  // Seam path (tests): ownership is checked against the injected read
  // and the patch goes through the injected update seam.
  if (deps?.readMessage || deps?.updateMessage) {
    const read = await tryReadMessageRecord(validRoomId, trimmedMessageId, deps);
    if (read.status === 'missing') {
      throw new Error('الرسالة غير موجودة.');
    }
    if (read.status === 'found' && read.message.senderUid !== uid) {
      throw new Error('لا يمكنك تعديل هذه الرسالة.');
    }
    if (deps.updateMessage) {
      await deps.updateMessage(validRoomId, trimmedMessageId, patch);
    }
    return;
  }

  // API path: the server checks ownership.
  await apiFetch('/api/room-messages', {
    method: 'PATCH',
    body: {
      roomId: validRoomId,
      messageId: trimmedMessageId,
      text,
      ...(patch.mentions !== undefined ? { mentions: patch.mentions } : {}),
    },
    fetchImpl: deps.fetchImpl,
    getIdToken: deps.getIdToken,
  });
}

export interface DeleteMessageDeps {
  getUid?: () => string;
  readMessage?: (
    roomId: string,
    messageId: string
  ) => Promise<RoomMessageRecord | null>;
  readRoom?: (roomId: string) => Promise<{ creatorUid?: string } | null>;
  deleteMessageDoc?: (roomId: string, messageId: string) => Promise<void>;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
}

// SPEC-ROOMUX R3.1: delete a message for everyone — hard delete, no
// soft-delete field, no placeholder. Allowed for the message owner or
// the room creator. A 'denied' read (plain member, see
// tryReadMessageRecord) skips the friendly checks; the server enforces
// owner / creator / developer.
export async function deleteMessage(
  roomId: string,
  roomCode: string,
  messageId: string,
  deps: DeleteMessageDeps = {}
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  const trimmedMessageId = messageId.trim();

  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  if (!ROOM_CONSTRAINTS.idPattern.test(trimmedMessageId)) {
    throw new Error('معرّف الرسالة غير صالح.');
  }

  const uid = deps?.getUid ? deps.getUid() : requireAuthenticatedUid();

  // Seam path (tests): ownership/creator checks run client-side
  // against the injected reads, then the injected delete seam runs.
  if (deps?.readMessage || deps?.readRoom || deps?.deleteMessageDoc) {
    const read = await tryReadMessageRecord(validRoomId, trimmedMessageId, deps);
    if (read.status === 'missing') {
      throw new Error('الرسالة غير موجودة.');
    }
    if (read.status === 'found') {
      const isOwner = read.message.senderUid === uid;
      let isCreator = false;
      if (!isOwner) {
        // The room doc's creatorUid is the only creator proof — never a
        // client claim. A creator can read the room doc; a denied read
        // means "not the creator" here (a creator's read succeeds).
        let creatorUid: string | undefined;
        try {
          const room = deps?.readRoom
            ? await deps.readRoom(validRoomId)
            : undefined;
          creatorUid = room?.creatorUid;
        } catch (error) {
          if (!isPermissionDeniedError(error)) throw error;
        }
        isCreator = creatorUid !== undefined && creatorUid === uid;
      }
      if (!isOwner && !isCreator) {
        throw new Error('لا يمكنك حذف هذه الرسالة.');
      }
    }
    if (deps.deleteMessageDoc) {
      await deps.deleteMessageDoc(validRoomId, trimmedMessageId);
    }
    return;
  }

  // API path: the server checks ownership/creator.
  await apiFetch('/api/room-messages', {
    method: 'DELETE',
    body: { roomId: validRoomId, messageId: trimmedMessageId },
    fetchImpl: deps.fetchImpl,
    getIdToken: deps.getIdToken,
  });
}

export interface MarkRoomAsReadDeps {
  getUid?: () => string;
  writeRead?: (roomId: string, uid: string) => Promise<void>;
  nowMs?: number;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
}

// §7.2: the read marker is written at most once per 30 s per room
// (shared with the throttle in mentions.shouldMarkRoomAsRead).
const lastReadWrites = new Map<string, number>();

// SPEC-CHATAPI-1.0.0 §8 — the reader's watermark for the
// unread-mention badge. Written at most once per 30 seconds per room
// (SPEC §8); a skipped write still returns false so callers can tell.
// Never throws — a failed watermark must never break reading.
export async function markRoomAsRead(
  roomId: string,
  uid: string,
  deps: MarkRoomAsReadDeps = {}
): Promise<boolean> {
  const validRoomId = assertValidRoomId(roomId);
  const trimmedUid = uid.trim();
  if (!trimmedUid) return false;
  const nowMs = deps?.nowMs ?? Date.now();
  const key = `${validRoomId}:${trimmedUid}`;
  const lastWrite = lastReadWrites.get(key) ?? null;
  if (!shouldMarkRoomAsRead(lastWrite, nowMs)) return false;
  try {
    if (deps?.writeRead) {
      await deps.writeRead(validRoomId, trimmedUid);
    } else {
      await apiFetch(`/api/rooms/${validRoomId}/read`, {
        method: 'POST',
        body: {},
        fetchImpl: deps.fetchImpl,
        getIdToken: deps.getIdToken,
      });
    }
    lastReadWrites.set(key, nowMs);
    return true;
  } catch {
    return false;
  }
}

export async function updateOwnRoomMemberProfile(
  roomId: string,
  memberId: string,
  roomCode: string,
  updates: {
    name?: string;
    avatarType?: AvatarType;
    avatarIcon?: string;
    avatarUrl?: string;
  },
  deps?: ApiFetchDeps
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const validMemberId = memberId.trim();
  const code = normalizeRoomCode(roomCode);
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  if (!ROOM_CONSTRAINTS.idPattern.test(validMemberId)) {
    throw new Error('معرّف العضو غير صالح.');
  }
  requireAuthenticatedUid();
  const hasAvatar =
    updates.avatarType !== undefined ||
    updates.avatarIcon !== undefined ||
    updates.avatarUrl !== undefined;
  const avatar = hasAvatar
    ? normalizeAvatarIdentity({
        avatarType: updates.avatarType,
        avatarIcon: updates.avatarIcon,
        avatarUrl: updates.avatarUrl,
      })
    : null;
  await apiFetch(`/api/rooms/${validRoomId}/members/${validMemberId}`, {
    method: 'PATCH',
    body: {
      ...(updates.name !== undefined ? { name: updates.name.trim() } : {}),
      ...(avatar
        ? {
            avatar: {
              avatarType: avatar.avatarType,
              avatarIcon: avatar.avatarIcon,
              ...(avatar.avatarUrl ? { avatarUrl: avatar.avatarUrl } : {}),
            },
          }
        : {}),
    },
    ...deps,
  });
}

// Declare (or self-correct) my own member type in a room. Self-only
// server-side: the endpoint 403s on anyone else's member row, creator
// included — nobody can reclassify another member.
export async function declareMemberType(
  roomId: string,
  memberId: string,
  memberType: MemberType,
  deps?: ApiFetchDeps
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const validMemberId = memberId.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(validMemberId)) {
    throw new Error('معرّف العضو غير صالح.');
  }
  requireAuth(deps);
  await apiFetch(`/api/rooms/${validRoomId}/members/${validMemberId}`, {
    method: 'PATCH',
    body: { memberType },
    defaultError: 'تعذر حفظ اختيارك حالياً. يرجى المحاولة مرة أخرى.',
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps?.getIdToken ? { getIdToken: deps.getIdToken } : {}),
  });
}

// --- Presence ----------------------------------------------------------------------

export interface RoomPresencePayload {
  memberId: string;
  name: string;
  isCreator: boolean;
  isOnline: boolean;
  avatarType?: AvatarType;
  avatarIcon?: PresetAvatarIconId;
  avatarUrl?: string;
  // SPEC-TYPING-1.0.0 §3.1: typing beat flag (boolean only — never
  // text). Absent = heartbeat, leave typing_until alone.
  isTyping?: boolean;
}

export interface UpsertRoomPresenceDeps {
  getUid?: () => string;
  writePresence?: (
    path: string,
    payload: Record<string, unknown>
  ) => Promise<void>;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
}

export async function upsertRoomPresence(
  roomId: string,
  roomCode: string,
  presence: RoomPresencePayload,
  deps: UpsertRoomPresenceDeps = {}
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const memberId = presence.memberId.trim();
  const code = normalizeRoomCode(roomCode);
  const name = presence.name.trim();

  if (!ROOM_CONSTRAINTS.idPattern.test(memberId)) {
    throw new Error('معرّف العضوية غير صالح.');
  }
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  if (!name || name.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
    throw new Error('اسم العضو غير صالح.');
  }

  const uid = deps?.getUid ? deps.getUid() : requireAuthenticatedUid();
  const avatar = normalizeAvatarIdentity({
    avatarType: presence.avatarType,
    avatarIcon: presence.avatarIcon,
    avatarUrl: presence.avatarUrl,
  });

  // Seam path (tests): the presence doc goes through the injected seam.
  if (deps?.writePresence) {
    const path = `rooms/${validRoomId}/presence/${memberId}`;
    const docPayload: Record<string, unknown> = {
      memberId,
      uid,
      name,
      isCreator: Boolean(presence.isCreator),
      isOnline: Boolean(presence.isOnline),
      avatarType: avatar.avatarType,
      avatarIcon: avatar.avatarIcon,
      ...(avatar.avatarType === 'image' && avatar.avatarUrl
        ? { avatarUrl: avatar.avatarUrl }
        : {}),
      roomCode: code,
      lastSeen: new Date(),
      // SPEC-TYPING-1.0.0 §3.1: the seam carries the flag like the API path.
      ...(presence.isTyping !== undefined
        ? { isTyping: presence.isTyping }
        : {}),
    };
    await deps.writePresence(path, docPayload);
    return;
  }

  // API path: the server resolves the member from the ID token and
  // takes the name/avatar from the member doc — the client only says
  // online (and, for a typing beat, whether it is typing).
  await apiFetch(`/api/rooms/${validRoomId}/presence`, {
    method: 'POST',
    body: {
      isOnline: Boolean(presence.isOnline),
      ...(presence.isTyping !== undefined
        ? { isTyping: presence.isTyping }
        : {}),
    },
    fetchImpl: deps.fetchImpl,
    getIdToken: deps.getIdToken,
  });
}

export async function markRoomPresenceOffline(
  roomId: string,
  roomCode: string,
  payload: Omit<RoomPresencePayload, 'isOnline'>,
  deps?: UpsertRoomPresenceDeps
): Promise<void> {
  await upsertRoomPresence(
    roomId,
    roomCode,
    { ...payload, isOnline: false },
    deps
  );
}

export function subscribeRoomPresence(
  roomId: string,
  roomCode: string,
  onPresence: (presence: RoomPresenceRecord[]) => void,
  onError?: (error: Error) => void
): () => void {
  const validRoomId = assertValidRoomId(roomId);
  void normalizeRoomCode(roomCode);
  // §7.1: presence list polls every 30 s; the heartbeat POST is
  // every 60 s on its own timer (RoomPage owns it).
  let stopped = false;
  const stop = createPoller(
    async () => {
      requireAuthenticatedUid();
      const payload = await apiFetch(`/api/rooms/${validRoomId}/presence`);
      const list = Array.isArray(payload.presence)
        ? (payload.presence as Record<string, unknown>[]).map(mapPresenceRecord)
        : [];
      if (!stopped) onPresence(list);
    },
    { intervalMs: 30000, onError }
  );
  return () => {
    stopped = true;
    stop();
  };
}
