import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentReference,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  isPresetAvatarIconId,
  normalizeAvatarIdentity,
  type AvatarIdentity,
  type AvatarType,
  type PresetAvatarIconId,
} from '../lib/avatars';
import {
  sanitizeHttpsMediaUrl,
  type RoomMediaType,
} from '../lib/media';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import type { RoomPresenceRecord } from '../lib/presence';
import { upsertUserRoomEntry, type UserRoomRecord } from './auth';
import {
  MAX_MENTIONS_PER_MESSAGE,
  resolveMentions,
  shouldMarkRoomAsRead,
  type MentionCandidate,
} from './mentions';
import { chooseIconForJoin, ensureIconClaim } from './iconClaims';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CREATOR_ROOMS_STORAGE_KEY = 'apps_showcase_creator_rooms_v1';
const VISITOR_SESSIONS_STORAGE_KEY = 'apps_showcase_visitor_sessions_v1';

export const DEFAULT_ROOM_RANKS = ['قائد', 'نائب', 'مشرف', 'عضو'] as const;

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

function isPermissionDeniedError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return (
    code === 'permission-denied' ||
    msg.includes('permission-denied') ||
    msg.includes('Missing or insufficient permissions')
  );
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
  // this (createRoom :457, updateRoomSettings :2373); the read path is
  // unchanged, so rooms stored earlier with a shorter code keep working
  // (grandfathered). MESSAGE_CONSTRAINTS.codeMinLength deliberately
  // stays 1: it guards the read path in sendRoomMessage (:3929), and
  // raising it would break messaging in those grandfathered rooms.
  codeMinLength: 8,
  codeMaxLength: 64,
  ranksMinCount: 1,
  ranksMaxCount: 20,
  rankMaxLength: 40,
} as const;

export const MESSAGE_CONSTRAINTS = {
  senderNameMinLength: 1,
  senderNameMaxLength: 60,
  senderRankMaxLength: 40,
  textMinLength: 0,
  textMaxLength: 2000,
  codeMinLength: 1,
  codeMaxLength: 64,
} as const;

export interface RoomSearchResult {
  id: string;
  name: string;
  description: string | null;
  ranks: string[];
  createdAt: Date | null;
}

export interface AllowedMemberDraft {
  name: string;
  rank: string;
}

export interface CreateRoomInput {
  name: string;
  description?: string;
  code: string;
  creatorName?: string;
  creatorAvatarType?: AvatarType;
  creatorAvatarIcon?: string;
  creatorAvatarUrl?: string;
  ranks?: string[];
  allowedMembers?: AllowedMemberDraft[];
}

export interface CreateRoomResult {
  roomId: string;
  creatorToken: string;
  creatorMemberId: string;
  creatorName: string;
  ranks: string[];
}

export interface RoomMemberRecord {
  id: string;
  name: string;
  rank: string;
  status: 'approved' | 'removed';
  roomCode?: string;
  preAllowed: boolean;
  isCreator: boolean;
  userId?: string;
  avatarType?: AvatarType;
  avatarIcon?: PresetAvatarIconId;
  avatarUrl?: string;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface JoinRequestRecord {
  id: string;
  name: string;
  requestedRank: string;
  uid?: string;
  avatarType?: AvatarType;
  avatarIcon?: PresetAvatarIconId;
  avatarUrl?: string;
  createdAt: Date | null;
}

export interface JoinDecisionRecord {
  requestId: string;
  memberId: string | null;
  name: string;
  rank: string;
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
  eventType: 'joined' | 'rank_changed' | 'removed';
  rank: string;
  previousRank: string | null;
  ts: Date | null;
}

export interface RoomMessageRecord {
  id: string;
  senderName: string;
  senderRank: string | null;
  memberId: string | null;
  senderUid?: string;
  senderAvatarType?: AvatarType;
  senderAvatarIcon?: PresetAvatarIconId;
  senderAvatarUrl?: string;
  text: string;
  mediaType?: RoomMediaType;
  mediaUrl?: string;
  mediaThumbUrl?: string;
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
  senderRank: string;
  memberId: string;
  senderAvatarType?: AvatarType;
  senderAvatarIcon?: string;
  senderAvatarUrl?: string;
  text?: string;
  mediaType?: RoomMediaType;
  mediaUrl?: string;
  mediaThumbUrl?: string;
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
  ranks: string[];
}

export interface VisitorRoomSession {
  roomId: string;
  code: string;
  requestId?: string;
  memberId?: string;
  memberName?: string;
  rank?: string;
  status: 'pending' | 'approved' | 'rejected' | 'removed';
}

function toDateOrNull(value: unknown): Date | null {
  if (value instanceof Timestamp) {
    return value.toDate();
  }
  if (value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate();
  }
  return null;
}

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
        ranks: [
          r.rank || DEFAULT_ROOM_RANKS[0],
          ...DEFAULT_ROOM_RANKS.slice(1).filter((d) => d !== r.rank),
        ],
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

export async function getRoomMemberById(
  roomId: string,
  memberId: string
): Promise<RoomMemberRecord | null> {
  const validRoomId = assertValidRoomId(roomId);
  const path = `rooms/${validRoomId}/members/${memberId}`;
  try {
    const snap = await getDoc(doc(db, 'rooms', validRoomId, 'members', memberId));
    if (!snap.exists()) return null;
    return mapMemberDoc(snap.id, snap.data());
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function normalizeRanksList(rawRanks?: string[]): string[] {
  const source = rawRanks && rawRanks.length > 0 ? rawRanks : [...DEFAULT_ROOM_RANKS];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of source) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > ROOM_CONSTRAINTS.rankMaxLength) {
      throw new Error(
        `اسم الرتبة يجب ألا يتجاوز ${ROOM_CONSTRAINTS.rankMaxLength} حرفاً.`
      );
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(trimmed);
    }
  }
  if (
    normalized.length < ROOM_CONSTRAINTS.ranksMinCount ||
    normalized.length > ROOM_CONSTRAINTS.ranksMaxCount
  ) {
    throw new Error(
      `يجب أن تحتوي الغرفة على رتبة واحدة على الأقل وبحد أقصى ${ROOM_CONSTRAINTS.ranksMaxCount} رتبة.`
    );
  }
  return normalized;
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

export async function createRoom(
  input: CreateRoomInput
): Promise<CreateRoomResult> {
  const name = input.name.trim();
  const code = normalizeRoomCode(input.code);
  const description = input.description?.trim() ?? '';
  const creatorName = (input.creatorName?.trim() || 'منشئ الغرفة').slice(
    0,
    MESSAGE_CONSTRAINTS.senderNameMaxLength
  );
  const ranks = normalizeRanksList(input.ranks);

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

  const creatorUid = requireAuthenticatedUid();
  const roomRef = doc(collection(db, 'rooms'));
  const roomId = roomRef.id;
  const searchRef = doc(db, 'roomSearch', roomId);
  const creatorToken = generateCreatorToken();
  const creatorMemberRef = doc(collection(db, 'rooms', roomId, 'members'));
  const creatorMemberId = creatorMemberRef.id;
  const creatorRank = ranks[0];
  const path = `rooms/${roomId}`;

  try {
    const batch = writeBatch(db);
    const createdAt = serverTimestamp();

    batch.set(roomRef, {
      name,
      ...(description ? { description } : {}),
      code,
      creatorToken,
      creatorUid,
      ranks,
      createdAt,
    });
    batch.set(searchRef, {
      name,
      ...(description ? { description } : {}),
      ranks,
      createdAt,
    });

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

    batch.set(creatorMemberRef, {
      name: creatorName,
      rank: creatorRank,
      status: 'approved',
      roomCode: code,
      preAllowed: true,
      isCreator: true,
      userId: creatorUid,
      ...(creatorAvatar
        ? {
            avatarType: creatorAvatar.avatarType,
            avatarIcon: creatorAvatar.avatarIcon,
            ...(creatorAvatar.avatarUrl
              ? { avatarUrl: creatorAvatar.avatarUrl }
              : {}),
          }
        : {}),
      proofId: 'initial_room_creation',
      createdAt,
      updatedAt: createdAt,
    });

    batch.set(doc(db, 'users', creatorUid, 'rooms', roomId), {
      roomId,
      roomName: name,
      role: 'creator',
      roomCode: code,
      creatorToken,
      memberId: creatorMemberId,
      memberName: creatorName,
      rank: creatorRank,
      updatedAt: createdAt,
    });

    const creatorHistRef = doc(collection(db, 'rooms', roomId, 'memberHistory'));
    batch.set(creatorHistRef, {
      memberId: creatorMemberId,
      memberName: creatorName,
      eventType: 'joined',
      rank: creatorRank,
      roomCode: code,
      proofId: 'initial_room_creation',
      ts: createdAt,
    });

    const seenNames = new Set<string>([creatorName.toLowerCase()]);
    for (const draft of input.allowedMembers ?? []) {
      const memberName = draft.name.trim();
      if (!memberName || memberName.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
        continue;
      }
      const key = memberName.toLowerCase();
      if (seenNames.has(key)) continue;
      seenNames.add(key);

      const resolvedRank = ranks.includes(draft.rank)
        ? draft.rank
        : ranks[ranks.length - 1];

      const memberRef = doc(collection(db, 'rooms', roomId, 'members'));
      batch.set(memberRef, {
        name: memberName,
        rank: resolvedRank,
        status: 'approved',
        roomCode: code,
        preAllowed: true,
        isCreator: false,
        proofId: 'initial_room_creation',
        createdAt,
        updatedAt: createdAt,
      });

      const histRef = doc(collection(db, 'rooms', roomId, 'memberHistory'));
      batch.set(histRef, {
        memberId: memberRef.id,
        memberName,
        eventType: 'joined',
        rank: resolvedRank,
        roomCode: code,
        proofId: 'initial_room_creation',
        ts: createdAt,
      });
    }

    await batch.commit();

    saveCreatorRoomSession({
      roomId,
      roomName: name,
      code,
      creatorToken,
      creatorMemberId,
      creatorName,
      ranks,
    });

    return {
      roomId,
      creatorToken,
      creatorMemberId,
      creatorName,
      ranks,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function getRoomPublicInfo(
  roomId: string
): Promise<RoomSearchResult | null> {
  const validRoomId = assertValidRoomId(roomId);
  const path = `roomSearch/${validRoomId}`;
  try {
    const snap = await getDoc(doc(db, 'roomSearch', validRoomId));
    if (!snap.exists()) {
      return null;
    }
    const data = snap.data();
    const rawRanks = Array.isArray(data.ranks)
      ? data.ranks.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
      : [];
    return {
      id: snap.id,
      name: typeof data.name === 'string' ? data.name : '',
      description:
        typeof data.description === 'string' && data.description.length > 0
          ? data.description
          : null,
      ranks: rawRanks,
      createdAt: toDateOrNull(data.createdAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribeRoomPublicInfo(
  roomId: string,
  onInfo: (info: RoomSearchResult | null) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const validRoomId = assertValidRoomId(roomId);
  const path = `roomSearch/${validRoomId}`;
  const ref = doc(db, 'roomSearch', validRoomId);

  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onInfo(null);
        return;
      }
      const data = snap.data();
      const rawRanks = Array.isArray(data.ranks)
        ? data.ranks.filter(
            (r): r is string => typeof r === 'string' && r.trim().length > 0
          )
        : [];
      onInfo({
        id: snap.id,
        name: typeof data.name === 'string' ? data.name : '',
        description:
          typeof data.description === 'string' && data.description.length > 0
            ? data.description
            : null,
        ranks: rawRanks,
        createdAt: toDateOrNull(data.createdAt),
      });
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
          return;
        }
        throw wrapped;
      }
    }
  );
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
  queryText = ''
): Promise<RoomSearchResult[]> {
  const path = 'roomSearch';
  try {
    const q = query(collection(db, path), orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const results: RoomSearchResult[] = snapshot.docs.map((docSnap) => {
      const data = docSnap.data();
      const rawRanks = Array.isArray(data.ranks)
        ? data.ranks.filter((r): r is string => typeof r === 'string')
        : [];
      return {
        id: docSnap.id,
        name: typeof data.name === 'string' ? data.name : '',
        description:
          typeof data.description === 'string' && data.description.length > 0
            ? data.description
            : null,
        ranks: rawRanks,
        createdAt: toDateOrNull(data.createdAt),
      };
    });

    return filterRoomsByName(results, queryText);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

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
} {
  const rawType = data.mediaType;
  if (rawType !== 'image' && rawType !== 'video') {
    return {};
  }
  const safeMediaUrl = sanitizeHttpsMediaUrl(data.mediaUrl);
  if (!safeMediaUrl) {
    return {};
  }
  const safeThumbUrl =
    rawType === 'video' ? sanitizeHttpsMediaUrl(data.mediaThumbUrl) : undefined;
  return {
    mediaType: rawType,
    mediaUrl: safeMediaUrl,
    ...(safeThumbUrl ? { mediaThumbUrl: safeThumbUrl } : {}),
  };
}

function mapMemberDoc(id: string, data: Record<string, unknown>): RoomMemberRecord {
  return {
    id,
    name: typeof data.name === 'string' ? data.name : '',
    rank: typeof data.rank === 'string' ? data.rank : '',
    status: data.status === 'removed' ? 'removed' : 'approved',
    roomCode: typeof data.roomCode === 'string' ? data.roomCode : undefined,
    preAllowed: Boolean(data.preAllowed),
    isCreator: Boolean(data.isCreator),
    userId: typeof data.userId === 'string' ? data.userId : undefined,
    ...extractAvatarFields(data),
    createdAt: toDateOrNull(data.createdAt),
    updatedAt: toDateOrNull(data.updatedAt),
  };
}

export interface RoomVerifyDeps {
  readRoomDoc?: (roomId: string) => Promise<{ code?: string } | null>;
  queryMembersByCode?: (
    roomId: string,
    code: string
  ) => Promise<RoomMemberRecord[]>;
  verifyMessagesByCode?: (roomId: string, code: string) => Promise<void>;
}

export async function verifyRoomCodeAndFetchMembers(
  roomId: string,
  roomCode: string,
  deps?: RoomVerifyDeps
): Promise<RoomMemberRecord[]> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }

  let roomDocVerified = false;
  try {
    const roomDoc = deps?.readRoomDoc
      ? await deps.readRoomDoc(validRoomId)
      : await (async () => {
          const snap = await getDoc(doc(db, 'rooms', validRoomId));
          if (!snap.exists()) return null;
          const data = snap.data();
          return {
            code: typeof data.code === 'string' ? data.code : '',
          };
        })();

    if (!roomDoc) {
      // SECFIX-1 FIX-3: the join gate shows ONE message for a missing
      // room and a wrong code — the existence distinction lives in this
      // log only, never in the UI. (Q5, Ali 2026-12-10 00:02: room
      // search by name stays public as-is; this fix covers the gate
      // only and touches nothing in search.)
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
    // SECFIX-1 FIX-3: the verify path only ever throws the unified
    // gate message now — a missing room is indistinguishable from a
    // wrong code by the time it leaves this function.
    if (
      roomReadErr instanceof Error &&
      roomReadErr.message === 'الرمز غير صحيح'
    ) {
      throw roomReadErr;
    }
    if (!isPermissionDeniedError(roomReadErr)) {
      handleFirestoreError(
        roomReadErr,
        OperationType.GET,
        `rooms/${validRoomId}`
      );
    }
  }

  const path = `rooms/${validRoomId}/members`;
  const messagesPath = `rooms/${validRoomId}/messages`;

  const verifyMessagesGate = async (): Promise<void> => {
    try {
      if (deps?.verifyMessagesByCode) {
        await deps.verifyMessagesByCode(validRoomId, code);
        return;
      }
      const msgQ = query(
        collection(db, messagesPath),
        where('roomCode', '==', code),
        limit(1)
      );
      await getDocs(msgQ);
    } catch (msgErr) {
      if (msgErr instanceof Error && msgErr.message === 'الرمز غير صحيح') {
        throw msgErr;
      }
      if (isPermissionDeniedError(msgErr)) {
        throw new Error('الرمز غير صحيح');
      }
      handleFirestoreError(msgErr, OperationType.LIST, messagesPath);
    }
  };

  try {
    let members: RoomMemberRecord[] = [];
    let membersDenied = false;
    let preAllowedDenied = false;

    if (deps?.queryMembersByCode) {
      try {
        members = await deps.queryMembersByCode(validRoomId, code);
      } catch (queryErr) {
        if (!isPermissionDeniedError(queryErr)) {
          throw queryErr;
        }
        membersDenied = true;
      }
    } else {
      try {
        const q = query(collection(db, path), where('roomCode', '==', code));
        const snapshot = await getDocs(q);
        members = snapshot.docs.map((docSnap) =>
          mapMemberDoc(docSnap.id, docSnap.data())
        );
      } catch (listErr) {
        if (!isPermissionDeniedError(listErr)) {
          throw listErr;
        }
        const uid = auth.currentUser?.uid;
        if (!uid) {
          membersDenied = true;
        } else {
          const collected = new Map<string, RoomMemberRecord>();
          const ownQ = query(
            collection(db, path),
            where('roomCode', '==', code),
            where('userId', '==', uid)
          );
          try {
            const ownSnap = await getDocs(ownQ);
            for (const docSnap of ownSnap.docs) {
              collected.set(docSnap.id, mapMemberDoc(docSnap.id, docSnap.data()));
            }
          } catch (ownErr) {
            if (!isPermissionDeniedError(ownErr)) {
              throw ownErr;
            }
          }
          const preAllowedQ = query(
            collection(db, path),
            where('roomCode', '==', code),
            where('preAllowed', '==', true),
            where('status', '==', 'approved'),
            where('isCreator', '==', false)
          );
          try {
            const preSnap = await getDocs(preAllowedQ);
            for (const docSnap of preSnap.docs) {
              if (!collected.has(docSnap.id)) {
                collected.set(
                  docSnap.id,
                  mapMemberDoc(docSnap.id, docSnap.data())
                );
              }
            }
          } catch (preErr) {
            if (!isPermissionDeniedError(preErr)) {
              throw preErr;
            }
            preAllowedDenied = true;
          }
          members = Array.from(collected.values());
        }
      }
    }

    if (
      membersDenied ||
      (!roomDocVerified && (members.length === 0 || preAllowedDenied))
    ) {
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
  } catch (error) {
    if (error instanceof Error && error.message === 'الرمز غير صحيح') {
      throw error;
    }
    if (isPermissionDeniedError(error)) {
      throw new Error('الرمز غير صحيح');
    }
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function findPreAllowedApprovedMember(
  members: RoomMemberRecord[],
  candidateName: string
): RoomMemberRecord | null {
  const needle = candidateName.trim().toLowerCase();
  if (!needle) return null;
  return (
    members.find(
      (m) =>
        m.status === 'approved' &&
        m.preAllowed &&
        !m.isCreator &&
        m.name.trim().toLowerCase() === needle
    ) ?? null
  );
}

/**
 * The creator's own member doc, if any: an approved doc with isCreator
 * and userId === uid. (SPEC-SCR §2.2: either the synced userRooms entry
 * with role 'creator' OR this doc identifies the creator.)
 */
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
    rank: userRoom.rank || DEFAULT_ROOM_RANKS[0],
    status: 'approved',
    roomCode: normalizeRoomCode(userRoom.roomCode),
    preAllowed: true,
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

export interface ClaimPreAllowedMemberDeps {
  getUid?: () => string;
  updateMemberDoc?: (
    path: string,
    patch: Record<string, unknown>
  ) => Promise<void>;
}

export async function claimPreAllowedMember(
  roomId: string,
  memberId: string,
  roomCode: string,
  deps?: ClaimPreAllowedMemberDeps
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const trimmedMemberId = memberId.trim();
  const code = normalizeRoomCode(roomCode);
  if (!ROOM_CONSTRAINTS.idPattern.test(trimmedMemberId)) {
    throw new Error('معرّف العضوية غير صالح.');
  }
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }

  const uid = deps?.getUid ? deps.getUid() : requireAuthenticatedUid();
  const path = `rooms/${validRoomId}/members/${trimmedMemberId}`;
  const patch: Record<string, unknown> = {
    userId: uid,
    updatedAt: deps?.updateMemberDoc ? new Date() : serverTimestamp(),
  };

  try {
    if (deps?.updateMemberDoc) {
      await deps.updateMemberDoc(path, patch);
    } else {
      await updateDoc(doc(db, 'rooms', validRoomId, 'members', trimmedMemberId), patch);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export type SubmitJoinResult =
  | { kind: 'pre_approved'; member: RoomMemberRecord }
  | { kind: 'pending'; requestId: string };

export interface SubmitJoinRequestDeps {
  getUid?: () => string;
  fetchMembers?: (roomId: string, code: string) => Promise<RoomMemberRecord[]>;
  claimPreAllowed?: (
    roomId: string,
    memberId: string,
    code: string
  ) => Promise<void>;
  updateMemberAvatar?: (
    roomId: string,
    memberId: string,
    code: string,
    input: {
      name: string;
      avatarType: AvatarType;
      avatarIcon?: string;
      avatarUrl?: string;
    }
  ) => Promise<void>;
  createJoinRequestDoc?: (
    roomId: string,
    payload: Record<string, unknown>
  ) => Promise<string>;
  syncUserRoom?: (
    uid: string,
    entry: Parameters<typeof upsertUserRoomEntry>[1]
  ) => Promise<void>;
}

export async function submitJoinRequest(
  roomId: string,
  roomCode: string,
  visitorName: string,
  requestedRank: string,
  roomName?: string,
  avatar?: {
    avatarType?: AvatarType;
    avatarIcon?: string;
    avatarUrl?: string;
  },
  deps?: SubmitJoinRequestDeps
): Promise<SubmitJoinResult> {
  const uid = deps?.getUid ? deps.getUid() : requireAuthenticatedUid();
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  const name = visitorName.trim();
  const rank = requestedRank.trim();

  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  if (!name || name.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
    throw new Error(
      `يجب أن يكون الاسم بين 1 و${MESSAGE_CONSTRAINTS.senderNameMaxLength} حرفاً.`
    );
  }
  if (!rank || rank.length > ROOM_CONSTRAINTS.rankMaxLength) {
    throw new Error('يرجى اختيار رتبة صالحة.');
  }

  const hasAvatar = Boolean(
    avatar &&
      (avatar.avatarType !== undefined ||
        avatar.avatarIcon !== undefined ||
        avatar.avatarUrl !== undefined)
  );
  const normalizedAvatar = hasAvatar ? normalizeAvatarIdentity(avatar) : null;

  let existingMembers: RoomMemberRecord[] = [];
  try {
    existingMembers = deps?.fetchMembers
      ? await deps.fetchMembers(validRoomId, code)
      : await verifyRoomCodeAndFetchMembers(validRoomId, code);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg !== 'الرمز غير صحيح' && !isPermissionDeniedError(err)) {
      throw err;
    }
  }

  // SPEC-SCR §2.2: the creator already owns his creator doc — he can never
  // need a join request for his own room. Refuse before anything is created.
  const creatorDoc = existingMembers.find(
    (m) => m.isCreator && m.userId === uid
  );
  if (creatorDoc) {
    throw new Error('أنت منشئ هذه الغرفة ولا تحتاج إلى طلب دخول.');
  }

  const syncEntry = deps?.syncUserRoom ?? upsertUserRoomEntry;
  const preAllowedMatch = findPreAllowedApprovedMember(existingMembers, name);
  if (
    preAllowedMatch &&
    (!preAllowedMatch.userId || preAllowedMatch.userId === uid)
  ) {
    let claimSucceeded = Boolean(preAllowedMatch.userId === uid);
    if (!preAllowedMatch.userId) {
      try {
        if (deps?.claimPreAllowed) {
          await deps.claimPreAllowed(validRoomId, preAllowedMatch.id, code);
        } else {
          await claimPreAllowedMember(validRoomId, preAllowedMatch.id, code);
        }
        claimSucceeded = true;
      } catch (claimErr) {
        if (!isPermissionDeniedError(claimErr)) {
          throw claimErr;
        }
      }
    }

    if (claimSucceeded) {
      let resolvedMember: RoomMemberRecord = {
        ...preAllowedMatch,
        userId: uid,
      };
      // SPEC-CHATAPI-1.0.0 §9 F5 (REV-B3): a pre-approved join must NOT
      // replace the member's own icon with a taken profile icon — the
      // member keeps their icon. Only overwrite the avatar when the
      // profile icon is free among the OTHER members (uploaded images
      // are outside reservation and always pass through).
      const profileIconFree =
        !normalizedAvatar ||
        normalizedAvatar.avatarType !== 'icon' ||
        !isPresetAvatarIconId(normalizedAvatar.avatarIcon) ||
        chooseIconForJoin(
          existingMembers.filter((m) => m.id !== preAllowedMatch.id),
          normalizedAvatar.avatarIcon
        ) === normalizedAvatar.avatarIcon;
      if (normalizedAvatar && profileIconFree) {
        try {
          if (deps?.updateMemberAvatar) {
            await deps.updateMemberAvatar(validRoomId, preAllowedMatch.id, code, {
              name: preAllowedMatch.name,
              avatarType: normalizedAvatar.avatarType,
              avatarIcon: normalizedAvatar.avatarIcon,
              avatarUrl: normalizedAvatar.avatarUrl,
            });
          } else {
            await updateOwnRoomMemberProfile(
              validRoomId,
              preAllowedMatch.id,
              code,
              {
                name: preAllowedMatch.name,
                avatarType: normalizedAvatar.avatarType,
                avatarIcon: normalizedAvatar.avatarIcon,
                avatarUrl: normalizedAvatar.avatarUrl,
              }
            );
          }
          resolvedMember = {
            ...resolvedMember,
            avatarType: normalizedAvatar.avatarType,
            avatarIcon: normalizedAvatar.avatarIcon,
            ...(normalizedAvatar.avatarUrl
              ? { avatarUrl: normalizedAvatar.avatarUrl }
              : {}),
          };
        } catch {
          // Non-fatal fallback: pre-approved entry still succeeds after userId claim.
        }
      }
      await syncEntry(uid, {
        roomId: validRoomId,
        roomName: roomName?.trim() || validRoomId,
        role: 'member',
        roomCode: code,
        memberId: resolvedMember.id,
        memberName: resolvedMember.name,
        rank: resolvedMember.rank,
      });
      return { kind: 'pre_approved', member: resolvedMember };
    }
  }

  // SPEC-CHATAPI-1.0.0 §9 F5 (REV-B3): the join flow picks a free icon
  // (chooseIconForJoin) — a taken profile icon never travels into the
  // request as-is. The requester only sees the members visible to them,
  // so approval re-resolves against the full list (see
  // approveJoinRequest); when the set is exhausted the profile icon is
  // kept and the member is prompted in-room.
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

  const requestPayload: Record<string, unknown> = {
    name,
    requestedRank: rank,
    roomCode: code,
    uid,
    ...(joinAvatar
      ? {
          avatarType: joinAvatar.avatarType,
          avatarIcon: joinAvatar.avatarIcon,
          ...(joinAvatar.avatarUrl
            ? { avatarUrl: joinAvatar.avatarUrl }
            : {}),
        }
      : {}),
    createdAt: deps?.createJoinRequestDoc ? new Date() : serverTimestamp(),
  };

  if (deps?.createJoinRequestDoc) {
    const requestId = await deps.createJoinRequestDoc(validRoomId, requestPayload);
    await syncEntry(uid, {
      roomId: validRoomId,
      roomName: roomName?.trim() || validRoomId,
      role: 'pending',
      roomCode: code,
      requestId,
      memberName: name,
      rank,
    });
    return { kind: 'pending', requestId };
  }

  const reqRef = doc(collection(db, 'rooms', validRoomId, 'joinRequests'));
  const path = `rooms/${validRoomId}/joinRequests/${reqRef.id}`;
  try {
    await setDoc(reqRef, requestPayload);
    await syncEntry(uid, {
      roomId: validRoomId,
      roomName: roomName?.trim() || validRoomId,
      role: 'pending',
      roomCode: code,
      requestId: reqRef.id,
      memberName: name,
      rank,
    });
    return { kind: 'pending', requestId: reqRef.id };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeJoinDecision(
  roomId: string,
  requestId: string,
  onDecision: (decision: JoinDecisionRecord | null) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const validRoomId = assertValidRoomId(roomId);
  const path = `rooms/${validRoomId}/decisions/${requestId}`;
  const ref = doc(db, 'rooms', validRoomId, 'decisions', requestId);

  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onDecision(null);
        return;
      }
      const data = snap.data();
      onDecision({
        requestId: typeof data.requestId === 'string' ? data.requestId : requestId,
        memberId: typeof data.memberId === 'string' ? data.memberId : null,
        name: typeof data.name === 'string' ? data.name : '',
        rank: typeof data.rank === 'string' ? data.rank : '',
        status: data.status === 'approved' ? 'approved' : 'rejected',
        uid: typeof data.uid === 'string' ? data.uid : undefined,
        ts: toDateOrNull(data.ts),
      });
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
          return;
        }
        throw wrapped;
      }
    }
  );
}

export function subscribeRoomMembers(
  roomId: string,
  roomCode: string,
  onMembers: (members: RoomMemberRecord[]) => void,
  onError?: (error: Error) => void,
  options?: { ownerUserId?: string }
): Unsubscribe {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${validRoomId}/members`;
  const q = options?.ownerUserId
    ? query(
        collection(db, path),
        where('roomCode', '==', code),
        where('userId', '==', options.ownerUserId)
      )
    : query(collection(db, path), where('roomCode', '==', code));

  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs
        .map((docSnap) => mapMemberDoc(docSnap.id, docSnap.data()))
        .sort((a, b) => {
          if (a.isCreator !== b.isCreator) return a.isCreator ? -1 : 1;
          const ta = a.createdAt ? a.createdAt.getTime() : Number.MAX_SAFE_INTEGER;
          const tb = b.createdAt ? b.createdAt.getTime() : Number.MAX_SAFE_INTEGER;
          return ta - tb;
        });
      onMembers(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
          return;
        }
        throw wrapped;
      }
    }
  );
}

export function subscribeRoomMember(
  roomId: string,
  memberId: string,
  onMember: (member: RoomMemberRecord | null) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const validRoomId = assertValidRoomId(roomId);
  const path = `rooms/${validRoomId}/members/${memberId}`;
  const ref = doc(db, 'rooms', validRoomId, 'members', memberId);

  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onMember(null);
        return;
      }
      onMember(mapMemberDoc(snap.id, snap.data()));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
          return;
        }
        throw wrapped;
      }
    }
  );
}

export function subscribeCreatorRoomState(
  roomId: string,
  roomCode: string,
  onUpdate: (state: {
    requests: JoinRequestWithDecision[];
    members: RoomMemberRecord[];
    history: MemberHistoryRecord[];
  }) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);

  let rawRequests: JoinRequestRecord[] = [];
  let decisionsMap = new Map<string, JoinDecisionRecord>();
  let members: RoomMemberRecord[] = [];
  let history: MemberHistoryRecord[] = [];

  const emit = () => {
    const merged: JoinRequestWithDecision[] = rawRequests
      .map((req) => ({
        request: req,
        decision: decisionsMap.get(req.id) ?? null,
      }))
      .sort((a, b) => {
        const ta = a.request.createdAt
          ? a.request.createdAt.getTime()
          : Number.MAX_SAFE_INTEGER;
        const tb = b.request.createdAt
          ? b.request.createdAt.getTime()
          : Number.MAX_SAFE_INTEGER;
        return tb - ta;
      });
    onUpdate({ requests: merged, members, history });
  };

  const handleErr = (err: unknown, path: string) => {
    try {
      handleFirestoreError(err, OperationType.LIST, path);
    } catch (wrapped) {
      if (onError && wrapped instanceof Error) {
        onError(wrapped);
        return;
      }
      throw wrapped;
    }
  };

  const reqPath = `rooms/${validRoomId}/joinRequests`;
  const unsubReq = onSnapshot(
    collection(db, reqPath),
    (snapshot) => {
      rawRequests = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: typeof data.name === 'string' ? data.name : '',
          requestedRank:
            typeof data.requestedRank === 'string' ? data.requestedRank : '',
          uid: typeof data.uid === 'string' ? data.uid : undefined,
          ...extractAvatarFields(data),
          createdAt: toDateOrNull(data.createdAt),
        };
      });
      emit();
    },
    (err) => handleErr(err, reqPath)
  );

  const decPath = `rooms/${validRoomId}/decisions`;
  const unsubDec = onSnapshot(
    collection(db, decPath),
    (snapshot) => {
      const nextMap = new Map<string, JoinDecisionRecord>();
      for (const d of snapshot.docs) {
        const data = d.data();
        const requestId = typeof data.requestId === 'string' ? data.requestId : d.id;
        nextMap.set(requestId, {
          requestId,
          memberId: typeof data.memberId === 'string' ? data.memberId : null,
          name: typeof data.name === 'string' ? data.name : '',
          rank: typeof data.rank === 'string' ? data.rank : '',
          status: data.status === 'approved' ? 'approved' : 'rejected',
          uid: typeof data.uid === 'string' ? data.uid : undefined,
          ts: toDateOrNull(data.ts),
        });
      }
      decisionsMap = nextMap;
      emit();
    },
    (err) => handleErr(err, decPath)
  );

  const unsubMembers = subscribeRoomMembers(
    validRoomId,
    code,
    (list) => {
      members = list;
      emit();
    },
    onError
  );

  const histPath = `rooms/${validRoomId}/memberHistory`;
  const unsubHist = onSnapshot(
    collection(db, histPath),
    (snapshot) => {
      history = snapshot.docs
        .map((d) => {
          const data = d.data();
          const eventType: MemberHistoryRecord['eventType'] =
            data.eventType === 'rank_changed'
              ? 'rank_changed'
              : data.eventType === 'removed'
                ? 'removed'
                : 'joined';
          return {
            id: d.id,
            memberId: typeof data.memberId === 'string' ? data.memberId : '',
            memberName:
              typeof data.memberName === 'string' ? data.memberName : '',
            eventType,
            rank: typeof data.rank === 'string' ? data.rank : '',
            previousRank:
              typeof data.previousRank === 'string' ? data.previousRank : null,
            ts: toDateOrNull(data.ts),
          };
        })
        .sort((a, b) => {
          const ta = a.ts ? a.ts.getTime() : Number.MAX_SAFE_INTEGER;
          const tb = b.ts ? b.ts.getTime() : Number.MAX_SAFE_INTEGER;
          return tb - ta;
        });
      emit();
    },
    (err) => handleErr(err, histPath)
  );

  return () => {
    unsubReq();
    unsubDec();
    unsubMembers();
    unsubHist();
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
  chosenRank?: string,
  deps?: ApproveJoinRequestDeps
): Promise<{ memberId: string }> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  const rank = (chosenRank || request.requestedRank).trim();
  const path = `rooms/${validRoomId}/decisions/${request.id}`;

  let requesterUid = request.uid;
  if (!requesterUid) {
    if (deps?.readJoinRequestUid) {
      requesterUid = (await deps.readJoinRequestUid(validRoomId, request.id)) ?? undefined;
    } else {
      const reqSnap = await getDoc(
        doc(db, 'rooms', validRoomId, 'joinRequests', request.id)
      );
      if (reqSnap.exists()) {
        const rawUid = reqSnap.data().uid;
        if (typeof rawUid === 'string' && rawUid.trim()) {
          requesterUid = rawUid.trim();
        }
      }
    }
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
      : await (async () => {
          const snap = await getDocs(collection(db, membersPath));
          return snap.docs.map((d) => mapMemberDoc(d.id, d.data()));
        })();
  } catch (listErr) {
    if (!isPermissionDeniedError(listErr)) {
      handleFirestoreError(listErr, OperationType.LIST, membersPath);
    }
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
          m.preAllowed &&
          m.name.trim().toLowerCase() === requestNameLower
      )
    : undefined;
  const matchedMember = existingUserMember ?? unclaimedPreAllowedMatch ?? null;

  const defaultBatcher = makeFirestoreBatchCommitter();
  const allocateDocId = deps?.allocateDocId ?? defaultBatcher.allocateDocId;
  const commitBatchOps = deps?.commitBatchOps ?? defaultBatcher.commitBatchOps;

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

  try {
    const ops: RoomSettingsBatchOp[] = [
      {
        kind: 'set',
        collectionPath: proofsPath,
        docId: decisionProofId,
        data: {
          creatorToken,
          action: 'approve_request',
          targetId: request.id,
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
          action: 'update_member_rank',
          targetId: matchedMember.id,
          ts: '__SERVER_TIMESTAMP__',
        },
      });
      ops.push({
        kind: 'update',
        collectionPath: membersPath,
        docId: matchedMember.id,
        data: {
          rank,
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
            rank,
            roomCode: code,
            proofId: memberProofId,
            ts: '__SERVER_TIMESTAMP__',
          },
        });
      } else if (matchedMember.rank !== rank) {
        ops.push({
          kind: 'set',
          collectionPath: historyPath,
          docId: allocateDocId(historyPath),
          data: {
            memberId: matchedMember.id,
            memberName: matchedMember.name,
            eventType: 'rank_changed',
            rank,
            previousRank: matchedMember.rank,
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
          rank,
          status: 'approved',
          roomCode: code,
          preAllowed: false,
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
          rank,
          roomCode: code,
          proofId: memberProofId,
          ts: '__SERVER_TIMESTAMP__',
        },
      });
    }

    ops.push({
      kind: 'set',
      collectionPath: decisionsPath,
      docId: request.id,
      data: {
        requestId: request.id,
        memberId: targetMemberId,
        name: request.name,
        rank,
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
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function rejectJoinRequest(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  request: JoinRequestRecord
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  const path = `rooms/${validRoomId}/decisions/${request.id}`;

  let requesterUid = request.uid;
  if (!requesterUid) {
    const reqSnap = await getDoc(
      doc(db, 'rooms', validRoomId, 'joinRequests', request.id)
    );
    if (reqSnap.exists()) {
      const rawUid = reqSnap.data().uid;
      if (typeof rawUid === 'string' && rawUid.trim()) {
        requesterUid = rawUid.trim();
      }
    }
  }
  if (!requesterUid) {
    throw new Error('تعذر تحديد معرف صاحب طلب الدخول.');
  }

  const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
  const decisionRef = doc(db, 'rooms', validRoomId, 'decisions', request.id);

  try {
    const batch = writeBatch(db);
    const ts = serverTimestamp();

    batch.set(proofRef, {
      creatorToken,
      action: 'reject_request',
      targetId: request.id,
      ts,
    });
    batch.set(decisionRef, {
      requestId: request.id,
      name: request.name,
      rank: request.requestedRank,
      status: 'rejected',
      uid: requesterUid,
      proofId: proofRef.id,
      ts,
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function addMemberByCreator(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  memberName: string,
  rank: string
): Promise<{ memberId: string }> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  const trimmedName = memberName.trim();
  const trimmedRank = rank.trim();
  if (!trimmedName || trimmedName.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
    throw new Error('يرجى إدخال اسم عضو صالح.');
  }

  const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
  const memberRef = doc(collection(db, 'rooms', validRoomId, 'members'));
  const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));
  const path = `rooms/${validRoomId}/members/${memberRef.id}`;

  try {
    const batch = writeBatch(db);
    const ts = serverTimestamp();

    batch.set(proofRef, {
      creatorToken,
      action: 'add_member',
      targetId: memberRef.id,
      ts,
    });
    batch.set(memberRef, {
      name: trimmedName,
      rank: trimmedRank,
      status: 'approved',
      roomCode: code,
      preAllowed: true,
      isCreator: false,
      proofId: proofRef.id,
      createdAt: ts,
      updatedAt: ts,
    });
    batch.set(histRef, {
      memberId: memberRef.id,
      memberName: trimmedName,
      eventType: 'joined',
      rank: trimmedRank,
      roomCode: code,
      proofId: proofRef.id,
      ts,
    });

    await batch.commit();
    return { memberId: memberRef.id };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateMemberRank(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  member: RoomMemberRecord,
  newRank: string
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  const trimmedRank = newRank.trim();
  if (!trimmedRank || trimmedRank === member.rank) return;
  const path = `rooms/${validRoomId}/members/${member.id}`;

  const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
  const memberRef = doc(db, 'rooms', validRoomId, 'members', member.id);
  const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));

  try {
    const batch = writeBatch(db);
    const ts = serverTimestamp();

    batch.set(proofRef, {
      creatorToken,
      action: 'update_member_rank',
      targetId: member.id,
      ts,
    });
    batch.update(memberRef, {
      rank: trimmedRank,
      proofId: proofRef.id,
      updatedAt: ts,
    });
    batch.set(histRef, {
      memberId: member.id,
      memberName: member.name,
      eventType: 'rank_changed',
      rank: trimmedRank,
      previousRank: member.rank,
      roomCode: code,
      proofId: proofRef.id,
      ts,
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeMember(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  member: RoomMemberRecord
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  const path = `rooms/${validRoomId}/members/${member.id}`;

  const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
  const memberRef = doc(db, 'rooms', validRoomId, 'members', member.id);
  const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));

  try {
    const batch = writeBatch(db);
    const ts = serverTimestamp();

    batch.set(proofRef, {
      creatorToken,
      action: 'remove_member',
      targetId: member.id,
      ts,
    });
    batch.update(memberRef, {
      status: 'removed',
      proofId: proofRef.id,
      updatedAt: ts,
    });
    batch.set(histRef, {
      memberId: member.id,
      memberName: member.name,
      eventType: 'removed',
      rank: member.rank,
      roomCode: code,
      proofId: proofRef.id,
      ts,
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface HealCreatorDuplicatesDeps {
  allocateDocId?: (collectionPath: string) => string;
  commitBatchOps?: (ops: RoomSettingsBatchOp[]) => Promise<void>;
}

/**
 * Self-heal for the duplicate in SPEC-SCR §2.1.6: when the creator enters,
 * mark every extra non-creator APPROVED doc for the same uid as removed.
 * The rules forbid the client from DELETING a member doc (developer-only),
 * so the cleanup reuses the creator-proof batch path of removeMember: a
 * 'remove_member' proof + status 'removed' + a history event. The members
 * panel already hides status 'removed' docs, so the duplicate disappears
 * from every view. Only docs for the creator's own uid are touched, never
 * the creator doc itself, and nothing happens when the creator doc cannot
 * be identified.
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

  const defaultBatcher = makeFirestoreBatchCommitter();
  const allocateDocId =
    deps?.allocateDocId ?? defaultBatcher.allocateDocId;
  const commitBatchOps =
    deps?.commitBatchOps ?? defaultBatcher.commitBatchOps;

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
        rank: dup.rank,
        roomCode: code,
        proofId,
        ts: '__SERVER_TIMESTAMP__',
      },
    });
  }

  await commitBatchOps(ops);
  return { removedCount: duplicates.length };
}

export interface UpdateRoomSettingsInput {
  roomId: string;
  oldCode: string;
  creatorToken: string;
  name: string;
  description?: string;
  code: string;
  ranks: string[];
  allowedMembers: Array<{ id?: string; name: string; rank: string }>;
  creatorUidOverride?: string | null;
  skipCallerRoomSync?: boolean;
}

export interface UpdateRoomSettingsResult {
  roomId: string;
  name: string;
  description: string | null;
  code: string;
  ranks: string[];
  creatorMemberId: string;
  creatorName: string;
}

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
  ranks?: string[];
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
}

const MAX_BATCH_WRITE_OPS = 450;

function makeFirestoreBatchCommitter(): {
  allocateDocId: (collectionPath: string) => string;
  commitBatchOps: (ops: RoomSettingsBatchOp[]) => Promise<void>;
} {
  return {
    allocateDocId: (collectionPath: string) => doc(collection(db, collectionPath)).id,
    commitBatchOps: async (ops: RoomSettingsBatchOp[]) => {
      if (ops.length === 0) return;
      const batch = writeBatch(db);
      const ts = serverTimestamp();
      for (const op of ops) {
        const ref = op.docId
          ? doc(db, op.collectionPath, op.docId)
          : doc(collection(db, op.collectionPath));
        const resolvedData: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(op.data)) {
          if (v === '__SERVER_TIMESTAMP__') {
            resolvedData[k] = ts;
          } else if (v === '__DELETE_FIELD__') {
            resolvedData[k] = deleteField();
          } else {
            resolvedData[k] = v;
          }
        }
        if (op.kind === 'set') {
          batch.set(ref, resolvedData);
        } else {
          batch.update(ref, resolvedData);
        }
      }
      await batch.commit();
    },
  };
}

function splitOpGroupsIntoBatches(
  groups: RoomSettingsBatchOp[][]
): RoomSettingsBatchOp[][] {
  const batches: RoomSettingsBatchOp[][] = [];
  let current: RoomSettingsBatchOp[] = [];
  for (const group of groups) {
    if (group.length === 0) continue;
    if (current.length > 0 && current.length + group.length > MAX_BATCH_WRITE_OPS) {
      batches.push(current);
      current = [];
    }
    current.push(...group);
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

export async function updateRoomSettings(
  input: UpdateRoomSettingsInput,
  deps?: RoomSettingsDeps
): Promise<UpdateRoomSettingsResult> {
  const validRoomId = assertValidRoomId(input.roomId);
  const oldCode = normalizeRoomCode(input.oldCode);
  const newCode = normalizeRoomCode(input.code);
  const name = input.name.trim();
  const description = input.description?.trim() ?? '';
  const creatorToken = input.creatorToken.trim();
  const ranks = normalizeRanksList(input.ranks);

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
  if (!oldCode) {
    throw new Error('تعذر التحقق من رمز الغرفة الحالي المخزن قبل الحفظ.');
  }
  if (
    newCode.length < ROOM_CONSTRAINTS.codeMinLength ||
    newCode.length > ROOM_CONSTRAINTS.codeMaxLength
  ) {
    throw new Error(
      `يجب أن يكون رمز الدخول بين ${ROOM_CONSTRAINTS.codeMinLength} و${ROOM_CONSTRAINTS.codeMaxLength} حرفاً.`
    );
  }

  const callerUid = deps?.getCallerUid
    ? deps.getCallerUid()
    : requireAuthenticatedUid();
  const targetUserRoomsUid = input.skipCallerRoomSync
    ? input.creatorUidOverride?.trim() || null
    : callerUid;

  // 1. Re-read live code from creator's userRooms record and live rooms/{roomId} doc BEFORE modifying anything.
  let shouldSyncCreatorUserRoom = !input.skipCallerRoomSync;
  let liveUserRoomCode: string | null = null;
  if (targetUserRoomsUid) {
    try {
      const userRoomState = deps?.readCreatorUserRoom
        ? await deps.readCreatorUserRoom(targetUserRoomsUid, validRoomId)
        : await (async () => {
            const snap = await getDoc(
              doc(db, 'users', targetUserRoomsUid, 'rooms', validRoomId)
            );
            if (!snap.exists()) return { exists: false };
            const data = snap.data();
            return {
              exists: true,
              roomCode: typeof data.roomCode === 'string' ? data.roomCode : '',
            };
          })();

      if (input.skipCallerRoomSync) {
        shouldSyncCreatorUserRoom = Boolean(userRoomState?.exists);
      }
      if (userRoomState?.exists && userRoomState.roomCode) {
        liveUserRoomCode = normalizeRoomCode(userRoomState.roomCode);
      }
    } catch (err) {
      if (input.skipCallerRoomSync) {
        shouldSyncCreatorUserRoom = false;
      } else if (!isPermissionDeniedError(err)) {
        handleFirestoreError(
          err,
          OperationType.GET,
          `users/${targetUserRoomsUid}/rooms/${validRoomId}`
        );
      }
    }
  }

  let liveRoomMeta: RoomDocMeta | null = null;
  let roomDocReadable = false;
  try {
    liveRoomMeta = deps?.readRoomDoc
      ? await deps.readRoomDoc(validRoomId)
      : await (async () => {
          const snap = await getDoc(doc(db, 'rooms', validRoomId));
          if (!snap.exists()) return null;
          const data = snap.data();
          return {
            name: typeof data.name === 'string' ? data.name : '',
            description:
              typeof data.description === 'string' ? data.description : null,
            code: typeof data.code === 'string' ? data.code : '',
            ranks: Array.isArray(data.ranks)
              ? data.ranks.filter((r): r is string => typeof r === 'string')
              : undefined,
            creatorUid:
              typeof data.creatorUid === 'string' ? data.creatorUid : null,
          };
        })();
    roomDocReadable = true;
  } catch (err) {
    if (!isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.GET, `rooms/${validRoomId}`);
    }
  }

  if (roomDocReadable && !liveRoomMeta) {
    throw new Error('الغرفة غير موجودة.');
  }

  const liveRoomCode = liveRoomMeta?.code
    ? normalizeRoomCode(liveRoomMeta.code)
    : null;

  if (liveUserRoomCode && liveUserRoomCode !== oldCode) {
    throw new Error(
      `تغيّر الرمز الحي في سجل المنشئ إلى (${liveUserRoomCode}) بدلاً من الرمز المخزن (${oldCode}). تم إيقاف الحفظ لتجنب انقسام الغرفة؛ أعد تحميل الصفحة أو استخدم «إصلاح رمز الغرفة».`
    );
  }
  if (liveRoomCode && liveRoomCode !== oldCode) {
    throw new Error(
      `تغيّر الرمز الفعلي للغرفة إلى (${liveRoomCode}) بدلاً من الرمز المخزن (${oldCode}). تم إيقاف الحفظ لتجنب انقسام الغرفة؛ أعد تحميل الصفحة أو استخدم «إصلاح رمز الغرفة».`
    );
  }
  if (liveRoomCode && liveUserRoomCode && liveRoomCode !== liveUserRoomCode) {
    throw new Error(
      'تم رصد اختلاف بين رمز الغرفة الفعلي وسجل المنشئ. استخدم زر «إصلاح رمز الغرفة» لتوحيد الرمز أولاً قبل حفظ الإعدادات.'
    );
  }

  // 2. Fetch existing members (preferring full creator list when allowed so stragglers are synced too).
  let existingMembers: RoomMemberRecord[] | null = null;
  try {
    existingMembers = deps?.listAllMembers
      ? await deps.listAllMembers(validRoomId)
      : await (async () => {
          const snap = await getDocs(
            collection(db, 'rooms', validRoomId, 'members')
          );
          return snap.docs.map((d) => mapMemberDoc(d.id, d.data()));
        })();
  } catch (err) {
    if (!isPermissionDeniedError(err)) {
      handleFirestoreError(
        err,
        OperationType.LIST,
        `rooms/${validRoomId}/members`
      );
    }
  }

  if (!existingMembers || (!liveRoomCode && !liveUserRoomCode)) {
    const verifiedMembers = deps?.verifyMembersByCode
      ? await deps.verifyMembersByCode(validRoomId, oldCode)
      : await verifyRoomCodeAndFetchMembers(validRoomId, oldCode, {
          readRoomDoc: deps?.readRoomDoc,
        });
    if (!existingMembers || existingMembers.length === 0) {
      existingMembers = verifiedMembers;
    }
  } else if (existingMembers.length === 0) {
    throw new Error('الرمز غير صحيح');
  }

  const codeChanged = newCode !== oldCode;

  const subcollections: readonly SyncSubcollectionName[] = [
    'joinRequests',
    'memberHistory',
    'messages',
    'presence',
  ];

  const defaultCollectSubDocs = async (
    sub: SyncSubcollectionName
  ): Promise<SubcollectionCodeDoc[]> => {
    try {
      const allSnap = await getDocs(collection(db, 'rooms', validRoomId, sub));
      return allSnap.docs
        .map((d) => {
          const rawCode =
            typeof d.data().roomCode === 'string' ? d.data().roomCode : '';
          return {
            subcollection: sub,
            id: d.id,
            roomCode: rawCode,
          };
        })
        .filter((item) => item.roomCode !== newCode);
    } catch (err) {
      if (!isPermissionDeniedError(err)) {
        handleFirestoreError(
          err,
          OperationType.LIST,
          `rooms/${validRoomId}/${sub}`
        );
      }
      const qSnap = await getDocs(
        query(
          collection(db, 'rooms', validRoomId, sub),
          where('roomCode', '==', oldCode)
        )
      );
      return qSnap.docs.map((d) => ({
        subcollection: sub,
        id: d.id,
        roomCode:
          typeof d.data().roomCode === 'string'
            ? d.data().roomCode
            : oldCode,
      }));
    }
  };

  let codeSyncDocs: SubcollectionCodeDoc[] = [];
  if (codeChanged) {
    const nested = await Promise.all(
      subcollections.map((sub) =>
        deps?.collectSubcollectionCodeDocs
          ? deps.collectSubcollectionCodeDocs(validRoomId, sub, oldCode, newCode)
          : defaultCollectSubDocs(sub)
      )
    );
    codeSyncDocs = nested.flat();
  }

  const creatorMember = existingMembers.find((m) => m.isCreator) ?? null;
  const creatorMemberId = creatorMember?.id ?? '';
  const creatorName = creatorMember?.name ?? 'منشئ الغرفة';

  const existingPreAllowedActive = existingMembers.filter(
    (m) => !m.isCreator && m.preAllowed && m.status === 'approved'
  );
  const otherMembers = existingMembers.filter(
    (m) => !m.isCreator && !(m.preAllowed && m.status === 'approved')
  );

  // Deduplicate desired allowedMembers against creator name and case-insensitive duplicates.
  const desiredAllowed: Array<{ id?: string; name: string; rank: string }> = [];
  const seenDesiredNames = new Set<string>([creatorName.toLowerCase()]);
  for (const item of input.allowedMembers) {
    const trimmedName = item.name.trim();
    if (
      !trimmedName ||
      trimmedName.length > MESSAGE_CONSTRAINTS.senderNameMaxLength
    ) {
      continue;
    }
    const key = trimmedName.toLowerCase();
    if (seenDesiredNames.has(key)) continue;
    seenDesiredNames.add(key);
    const resolvedRank = ranks.includes(item.rank)
      ? item.rank
      : ranks[ranks.length - 1];
    desiredAllowed.push({
      id: item.id,
      name: trimmedName,
      rank: resolvedRank,
    });
  }

  const defaultBatcher = makeFirestoreBatchCommitter();
  const allocateDocId = deps?.allocateDocId ?? defaultBatcher.allocateDocId;
  const commitBatchOps = deps?.commitBatchOps ?? defaultBatcher.commitBatchOps;
  const saveLocalSession = deps?.saveLocalCreatorSession ?? saveCreatorRoomSession;

  const proofsPath = `rooms/${validRoomId}/creatorProofs`;
  const membersPath = `rooms/${validRoomId}/members`;
  const historyPath = `rooms/${validRoomId}/memberHistory`;
  const creatorRank = ranks[0];

  // Build rollback tracking for multi-batch resilience.
  interface RollbackMemberEntry {
    memberId: string;
    isNew: boolean;
    prevStatus: 'approved' | 'removed';
    prevRank: string;
    prevCode: string;
    prevPreAllowed: boolean;
  }
  const rollbackMembers: RollbackMemberEntry[] = [];
  const rollbackSubDocs: SubcollectionCodeDoc[] = [];

  const roomProofId = allocateDocId(proofsPath);
  const coreGroup: RoomSettingsBatchOp[] = [
    {
      kind: 'set',
      collectionPath: proofsPath,
      docId: roomProofId,
      data: {
        creatorToken,
        action: 'update_room_settings',
        targetId: validRoomId,
        ts: '__SERVER_TIMESTAMP__',
      },
    },
    {
      kind: 'update',
      collectionPath: 'rooms',
      docId: validRoomId,
      data: {
        name,
        description: description ? description : '__DELETE_FIELD__',
        code: newCode,
        ranks,
        proofId: roomProofId,
        updatedAt: '__SERVER_TIMESTAMP__',
      },
    },
    {
      kind: 'update',
      collectionPath: 'roomSearch',
      docId: validRoomId,
      data: {
        name,
        description: description ? description : '__DELETE_FIELD__',
        ranks,
        updatedAt: '__SERVER_TIMESTAMP__',
      },
    },
  ];

  if (shouldSyncCreatorUserRoom && targetUserRoomsUid) {
    coreGroup.push({
      kind: 'set',
      collectionPath: `users/${targetUserRoomsUid}/rooms`,
      docId: validRoomId,
      data: {
        roomId: validRoomId,
        roomName: name,
        role: 'creator',
        roomCode: newCode,
        creatorToken,
        ...(creatorMemberId ? { memberId: creatorMemberId } : {}),
        memberName: creatorName,
        rank: creatorRank,
        updatedAt: '__SERVER_TIMESTAMP__',
      },
    });
  }

  // Keep every [proof, member, optionalHistory] tuple atomic within its group.
  const memberGroups: Array<{
    ops: RoomSettingsBatchOp[];
    rollback: RollbackMemberEntry;
  }> = [];

  if (
    creatorMember &&
    (creatorMember.rank !== creatorRank ||
      codeChanged ||
      normalizeRoomCode(creatorMember.roomCode ?? '') !== newCode)
  ) {
    const proofId = allocateDocId(proofsPath);
    const ops: RoomSettingsBatchOp[] = [
      {
        kind: 'set',
        collectionPath: proofsPath,
        docId: proofId,
        data: {
          creatorToken,
          action: 'update_member_rank',
          targetId: creatorMember.id,
          ts: '__SERVER_TIMESTAMP__',
        },
      },
      {
        kind: 'update',
        collectionPath: membersPath,
        docId: creatorMember.id,
        data: {
          rank: creatorRank,
          roomCode: newCode,
          proofId,
          updatedAt: '__SERVER_TIMESTAMP__',
        },
      },
    ];
    if (creatorMember.rank !== creatorRank) {
      ops.push({
        kind: 'set',
        collectionPath: historyPath,
        docId: allocateDocId(historyPath),
        data: {
          memberId: creatorMember.id,
          memberName: creatorMember.name,
          eventType: 'rank_changed',
          rank: creatorRank,
          previousRank: creatorMember.rank,
          roomCode: newCode,
          proofId,
          ts: '__SERVER_TIMESTAMP__',
        },
      });
    }
    memberGroups.push({
      ops,
      rollback: {
        memberId: creatorMember.id,
        isNew: false,
        prevStatus: creatorMember.status,
        prevRank: creatorMember.rank,
        prevCode: creatorMember.roomCode ?? oldCode,
        prevPreAllowed: creatorMember.preAllowed,
      },
    });
  }

  const handledExistingIds = new Set<string>();

  for (const existingMember of existingPreAllowedActive) {
    const matched =
      desiredAllowed.find(
        (d) =>
          (d.id && d.id === existingMember.id) ||
          d.name.toLowerCase() === existingMember.name.toLowerCase()
      ) ?? null;

    if (matched) {
      handledExistingIds.add(matched.name.toLowerCase());
      const nextRank = matched.rank;
      if (
        nextRank !== existingMember.rank ||
        codeChanged ||
        normalizeRoomCode(existingMember.roomCode ?? '') !== newCode
      ) {
        const proofId = allocateDocId(proofsPath);
        const ops: RoomSettingsBatchOp[] = [
          {
            kind: 'set',
            collectionPath: proofsPath,
            docId: proofId,
            data: {
              creatorToken,
              action: 'update_member_rank',
              targetId: existingMember.id,
              ts: '__SERVER_TIMESTAMP__',
            },
          },
          {
            kind: 'update',
            collectionPath: membersPath,
            docId: existingMember.id,
            data: {
              rank: nextRank,
              roomCode: newCode,
              proofId,
              updatedAt: '__SERVER_TIMESTAMP__',
            },
          },
        ];
        if (nextRank !== existingMember.rank) {
          ops.push({
            kind: 'set',
            collectionPath: historyPath,
            docId: allocateDocId(historyPath),
            data: {
              memberId: existingMember.id,
              memberName: existingMember.name,
              eventType: 'rank_changed',
              rank: nextRank,
              previousRank: existingMember.rank,
              roomCode: newCode,
              proofId,
              ts: '__SERVER_TIMESTAMP__',
            },
          });
        }
        memberGroups.push({
          ops,
          rollback: {
            memberId: existingMember.id,
            isNew: false,
            prevStatus: existingMember.status,
            prevRank: existingMember.rank,
            prevCode: existingMember.roomCode ?? oldCode,
            prevPreAllowed: existingMember.preAllowed,
          },
        });
      }
    } else {
      const safeRank = ranks.includes(existingMember.rank)
        ? existingMember.rank
        : ranks[ranks.length - 1];
      const proofId = allocateDocId(proofsPath);
      const ops: RoomSettingsBatchOp[] = [
        {
          kind: 'set',
          collectionPath: proofsPath,
          docId: proofId,
          data: {
            creatorToken,
            action: 'remove_member',
            targetId: existingMember.id,
            ts: '__SERVER_TIMESTAMP__',
          },
        },
        {
          kind: 'update',
          collectionPath: membersPath,
          docId: existingMember.id,
          data: {
            status: 'removed',
            rank: safeRank,
            roomCode: newCode,
            proofId,
            updatedAt: '__SERVER_TIMESTAMP__',
          },
        },
        {
          kind: 'set',
          collectionPath: historyPath,
          docId: allocateDocId(historyPath),
          data: {
            memberId: existingMember.id,
            memberName: existingMember.name,
            eventType: 'removed',
            rank: safeRank,
            roomCode: newCode,
            proofId,
            ts: '__SERVER_TIMESTAMP__',
          },
        },
      ];
      memberGroups.push({
        ops,
        rollback: {
          memberId: existingMember.id,
          isNew: false,
          prevStatus: existingMember.status,
          prevRank: existingMember.rank,
          prevCode: existingMember.roomCode ?? oldCode,
          prevPreAllowed: existingMember.preAllowed,
        },
      });
    }
  }

  for (const m of otherMembers) {
    const desiredMatch =
      m.status === 'approved'
        ? desiredAllowed.find(
            (d) =>
              !handledExistingIds.has(d.name.toLowerCase()) &&
              d.name.toLowerCase() === m.name.toLowerCase()
          )
        : undefined;

    if (desiredMatch) {
      handledExistingIds.add(desiredMatch.name.toLowerCase());
      const proofId = allocateDocId(proofsPath);
      const ops: RoomSettingsBatchOp[] = [
        {
          kind: 'set',
          collectionPath: proofsPath,
          docId: proofId,
          data: {
            creatorToken,
            action: 'update_member_rank',
            targetId: m.id,
            ts: '__SERVER_TIMESTAMP__',
          },
        },
        {
          kind: 'update',
          collectionPath: membersPath,
          docId: m.id,
          data: {
            preAllowed: true,
            rank: desiredMatch.rank,
            roomCode: newCode,
            proofId,
            updatedAt: '__SERVER_TIMESTAMP__',
          },
        },
      ];
      if (desiredMatch.rank !== m.rank) {
        ops.push({
          kind: 'set',
          collectionPath: historyPath,
          docId: allocateDocId(historyPath),
          data: {
            memberId: m.id,
            memberName: m.name,
            eventType: 'rank_changed',
            rank: desiredMatch.rank,
            previousRank: m.rank,
            roomCode: newCode,
            proofId,
            ts: '__SERVER_TIMESTAMP__',
          },
        });
      }
      memberGroups.push({
        ops,
        rollback: {
          memberId: m.id,
          isNew: false,
          prevStatus: m.status,
          prevRank: m.rank,
          prevCode: m.roomCode ?? oldCode,
          prevPreAllowed: m.preAllowed,
        },
      });
      continue;
    }

    const rankWasRemoved = !ranks.includes(m.rank);
    const targetRank = rankWasRemoved ? ranks[ranks.length - 1] : m.rank;
    if (
      codeChanged ||
      normalizeRoomCode(m.roomCode ?? '') !== newCode ||
      (m.status === 'approved' && rankWasRemoved)
    ) {
      const proofId = allocateDocId(proofsPath);
      const ops: RoomSettingsBatchOp[] = [
        {
          kind: 'set',
          collectionPath: proofsPath,
          docId: proofId,
          data: {
            creatorToken,
            action: 'update_member_rank',
            targetId: m.id,
            ts: '__SERVER_TIMESTAMP__',
          },
        },
        {
          kind: 'update',
          collectionPath: membersPath,
          docId: m.id,
          data: {
            rank: targetRank,
            roomCode: newCode,
            proofId,
            updatedAt: '__SERVER_TIMESTAMP__',
          },
        },
      ];
      if (m.status === 'approved' && rankWasRemoved) {
        ops.push({
          kind: 'set',
          collectionPath: historyPath,
          docId: allocateDocId(historyPath),
          data: {
            memberId: m.id,
            memberName: m.name,
            eventType: 'rank_changed',
            rank: targetRank,
            previousRank: m.rank,
            roomCode: newCode,
            proofId,
            ts: '__SERVER_TIMESTAMP__',
          },
        });
      }
      memberGroups.push({
        ops,
        rollback: {
          memberId: m.id,
          isNew: false,
          prevStatus: m.status,
          prevRank: m.rank,
          prevCode: m.roomCode ?? oldCode,
          prevPreAllowed: m.preAllowed,
        },
      });
    }
  }

  for (const draft of desiredAllowed) {
    if (handledExistingIds.has(draft.name.toLowerCase())) {
      continue;
    }
    const proofId = allocateDocId(proofsPath);
    const memberId = allocateDocId(membersPath);
    const histId = allocateDocId(historyPath);

    memberGroups.push({
      ops: [
        {
          kind: 'set',
          collectionPath: proofsPath,
          docId: proofId,
          data: {
            creatorToken,
            action: 'add_member',
            targetId: memberId,
            ts: '__SERVER_TIMESTAMP__',
          },
        },
        {
          kind: 'set',
          collectionPath: membersPath,
          docId: memberId,
          data: {
            name: draft.name,
            rank: draft.rank,
            status: 'approved',
            roomCode: newCode,
            preAllowed: true,
            isCreator: false,
            proofId,
            createdAt: '__SERVER_TIMESTAMP__',
            updatedAt: '__SERVER_TIMESTAMP__',
          },
        },
        {
          kind: 'set',
          collectionPath: historyPath,
          docId: histId,
          data: {
            memberId,
            memberName: draft.name,
            eventType: 'joined',
            rank: draft.rank,
            roomCode: newCode,
            proofId,
            ts: '__SERVER_TIMESTAMP__',
          },
        },
      ],
      rollback: {
        memberId,
        isNew: true,
        prevStatus: 'approved',
        prevRank: draft.rank,
        prevCode: oldCode,
        prevPreAllowed: true,
      },
    });
  }

  const allPrimaryGroups: RoomSettingsBatchOp[][] = [
    coreGroup,
    ...memberGroups.map((g) => g.ops),
  ];
  const primaryBatches = splitOpGroupsIntoBatches(allPrimaryGroups);
  const path = `rooms/${validRoomId}`;
  let committedPrimaryBatches = 0;

  try {
    for (let i = 0; i < primaryBatches.length; i++) {
      await commitBatchOps(primaryBatches[i]);
      committedPrimaryBatches = i + 1;
    }

    if (committedPrimaryBatches > 0) {
      rollbackMembers.push(...memberGroups.map((g) => g.rollback));
    }

    // Sync roomCode across existing messages, requests, decisions, and history in chunks.
    for (let i = 0; i < codeSyncDocs.length; i += 400) {
      const chunk = codeSyncDocs.slice(i, i + 400);
      await commitBatchOps(
        chunk.map((item) => ({
          kind: 'update' as const,
          collectionPath: `rooms/${validRoomId}/${item.subcollection}`,
          docId: item.id,
          data: { roomCode: newCode },
        }))
      );
      rollbackSubDocs.push(...chunk);
    }

    if (!input.skipCallerRoomSync) {
      saveLocalSession({
        roomId: validRoomId,
        roomName: name,
        code: newCode,
        creatorToken,
        creatorMemberId,
        creatorName,
        ranks,
      });
    }

    return {
      roomId: validRoomId,
      name,
      description: description || null,
      code: newCode,
      ranks,
      creatorMemberId,
      creatorName,
    };
  } catch (error) {
    // If Batch 0 already committed rooms.code = newCode and a later batch failed,
    // roll back rooms.code, userRoom, members, and subcollection docs back to oldCode.
    if (committedPrimaryBatches > 0 && codeChanged) {
      try {
        const prevRoomName = liveRoomMeta?.name || name;
        const prevRoomDesc =
          liveRoomMeta?.description !== undefined
            ? liveRoomMeta.description
            : description || null;
        const prevRanks =
          liveRoomMeta?.ranks && liveRoomMeta.ranks.length > 0
            ? liveRoomMeta.ranks
            : ranks;

        const rbRoomProofId = allocateDocId(proofsPath);
        const rbCoreGroup: RoomSettingsBatchOp[] = [
          {
            kind: 'set',
            collectionPath: proofsPath,
            docId: rbRoomProofId,
            data: {
              creatorToken,
              action: 'update_room_settings',
              targetId: validRoomId,
              ts: '__SERVER_TIMESTAMP__',
            },
          },
          {
            kind: 'update',
            collectionPath: 'rooms',
            docId: validRoomId,
            data: {
              name: prevRoomName,
              description: prevRoomDesc ? prevRoomDesc : '__DELETE_FIELD__',
              code: oldCode,
              ranks: prevRanks,
              proofId: rbRoomProofId,
              updatedAt: '__SERVER_TIMESTAMP__',
            },
          },
          {
            kind: 'update',
            collectionPath: 'roomSearch',
            docId: validRoomId,
            data: {
              name: prevRoomName,
              description: prevRoomDesc ? prevRoomDesc : '__DELETE_FIELD__',
              ranks: prevRanks,
              updatedAt: '__SERVER_TIMESTAMP__',
            },
          },
        ];

        if (shouldSyncCreatorUserRoom && targetUserRoomsUid) {
          rbCoreGroup.push({
            kind: 'set',
            collectionPath: `users/${targetUserRoomsUid}/rooms`,
            docId: validRoomId,
            data: {
              roomId: validRoomId,
              roomName: prevRoomName,
              role: 'creator',
              roomCode: oldCode,
              creatorToken,
              ...(creatorMemberId ? { memberId: creatorMemberId } : {}),
              memberName: creatorName,
              rank: prevRanks[0],
              updatedAt: '__SERVER_TIMESTAMP__',
            },
          });
        }

        const rbMemberGroups: RoomSettingsBatchOp[][] = [];
        for (const m of existingMembers) {
          const proofId = allocateDocId(proofsPath);
          const safePrevRank = prevRanks.includes(m.rank)
            ? m.rank
            : prevRanks[prevRanks.length - 1];
          const prevCode = m.roomCode ?? oldCode;
          rbMemberGroups.push([
            {
              kind: 'set',
              collectionPath: proofsPath,
              docId: proofId,
              data: {
                creatorToken,
                action: 'update_member_rank',
                targetId: m.id,
                ts: '__SERVER_TIMESTAMP__',
              },
            },
            {
              kind: 'update',
              collectionPath: membersPath,
              docId: m.id,
              data: m.isCreator
                ? {
                    rank: safePrevRank,
                    roomCode: prevCode,
                    proofId,
                    updatedAt: '__SERVER_TIMESTAMP__',
                  }
                : {
                    status: m.status,
                    preAllowed: m.preAllowed,
                    rank: safePrevRank,
                    roomCode: prevCode,
                    proofId,
                    updatedAt: '__SERVER_TIMESTAMP__',
                  },
            },
          ]);
        }

        // Also update any newly added members from rollbackMembers to oldCode & removed so nothing leaks under newCode.
        for (const added of rollbackMembers) {
          if (!added.isNew) continue;
          const proofId = allocateDocId(proofsPath);
          const safePrevRank = prevRanks[prevRanks.length - 1];
          rbMemberGroups.push([
            {
              kind: 'set',
              collectionPath: proofsPath,
              docId: proofId,
              data: {
                creatorToken,
                action: 'remove_member',
                targetId: added.memberId,
                ts: '__SERVER_TIMESTAMP__',
              },
            },
            {
              kind: 'update',
              collectionPath: membersPath,
              docId: added.memberId,
              data: {
                status: 'removed',
                rank: safePrevRank,
                roomCode: oldCode,
                proofId,
                updatedAt: '__SERVER_TIMESTAMP__',
              },
            },
          ]);
        }

        const rbBatches = splitOpGroupsIntoBatches([rbCoreGroup, ...rbMemberGroups]);
        for (const rbBatch of rbBatches) {
          await commitBatchOps(rbBatch);
        }

        for (let i = 0; i < rollbackSubDocs.length; i += 400) {
          const chunk = rollbackSubDocs.slice(i, i + 400);
          await commitBatchOps(
            chunk.map((item) => ({
              kind: 'update' as const,
              collectionPath: `rooms/${validRoomId}/${item.subcollection}`,
              docId: item.id,
              data: { roomCode: item.roomCode || oldCode },
            }))
          );
        }
      } catch {
        // Ignore secondary rollback failure; primary failure error below reports split warning.
      }
      throw new Error(
        'تعذّر إكمال مزامنة رمز الغرفة لجميع الأعضاء والسجلات، وتمت استعادة الرمز القديم لتجنب انقسام الغرفة.'
      );
    }

    handleFirestoreError(error, OperationType.UPDATE, path);
  }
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
  readRoomDoc?: (roomId: string) => Promise<RoomDocMeta | null>;
  readCreatorUserRoom?: (
    uid: string,
    roomId: string
  ) => Promise<{ exists: boolean; roomCode?: string; memberId?: string; memberName?: string; roomName?: string; rank?: string } | null>;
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

export async function repairRoomCodeSync(
  input: RepairRoomCodeInput,
  deps?: RepairRoomCodeDeps
): Promise<RepairRoomCodeResult> {
  const validRoomId = assertValidRoomId(input.roomId);
  const creatorToken = input.creatorToken.trim();
  if (!creatorToken) {
    throw new Error('رمز إدارة الغرفة مفقود.');
  }

  const callerUid = deps?.getCallerUid
    ? deps.getCallerUid()
    : requireAuthenticatedUid();
  const targetUserRoomsUid = input.skipCallerRoomSync
    ? input.creatorUidOverride?.trim() || null
    : callerUid;

  let roomMeta: RoomDocMeta | null = null;
  try {
    roomMeta = deps?.readRoomDoc
      ? await deps.readRoomDoc(validRoomId)
      : await (async () => {
          const snap = await getDoc(doc(db, 'rooms', validRoomId));
          if (!snap.exists()) return null;
          const data = snap.data();
          return {
            name: typeof data.name === 'string' ? data.name : '',
            description:
              typeof data.description === 'string' ? data.description : null,
            code: typeof data.code === 'string' ? data.code : '',
            ranks: Array.isArray(data.ranks)
              ? data.ranks.filter((r): r is string => typeof r === 'string')
              : undefined,
            creatorUid:
              typeof data.creatorUid === 'string' ? data.creatorUid : null,
          };
        })();
  } catch (err) {
    if (!isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.GET, `rooms/${validRoomId}`);
    }
  }

  let userRoomMeta: {
    exists: boolean;
    roomCode?: string;
    memberId?: string;
    memberName?: string;
    roomName?: string;
    rank?: string;
  } | null = null;
  if (targetUserRoomsUid) {
    try {
      userRoomMeta = deps?.readCreatorUserRoom
        ? await deps.readCreatorUserRoom(targetUserRoomsUid, validRoomId)
        : await (async () => {
            const snap = await getDoc(
              doc(db, 'users', targetUserRoomsUid, 'rooms', validRoomId)
            );
            if (!snap.exists()) return { exists: false };
            const d = snap.data();
            return {
              exists: true,
              roomCode: typeof d.roomCode === 'string' ? d.roomCode : '',
              memberId: typeof d.memberId === 'string' ? d.memberId : undefined,
              memberName:
                typeof d.memberName === 'string' ? d.memberName : undefined,
              roomName: typeof d.roomName === 'string' ? d.roomName : undefined,
              rank: typeof d.rank === 'string' ? d.rank : undefined,
            };
          })();
    } catch (err) {
      if (!isPermissionDeniedError(err)) {
        handleFirestoreError(
          err,
          OperationType.GET,
          `users/${targetUserRoomsUid}/rooms/${validRoomId}`
        );
      }
    }
  }

  const rawRoomDocCode = roomMeta?.code ?? '';
  const targetCode = normalizeRoomCode(
    rawRoomDocCode || userRoomMeta?.roomCode || input.fallbackCode || ''
  );
  if (!targetCode) {
    throw new Error('تعذّر تحديد رمز الغرفة الحالي لإعادة المزامنة.');
  }

  const candidateCodeSet = new Set<string>();
  const addCandidate = (raw?: string | null) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (trimmed) candidateCodeSet.add(trimmed);
    const norm = normalizeRoomCode(raw);
    if (norm) candidateCodeSet.add(norm);
  };
  addCandidate(targetCode);
  addCandidate(rawRoomDocCode);
  addCandidate(userRoomMeta?.roomCode);
  addCandidate(input.fallbackCode);
  for (const extra of input.extraCandidateCodes ?? []) {
    addCandidate(extra);
  }
  const candidateCodes = Array.from(candidateCodeSet);

  // Fetch all members (full collection read for creators/developers, with fallback across candidate codes).
  let allMembers: RoomMemberRecord[] = [];
  if (deps?.listAllMembers) {
    allMembers = await deps.listAllMembers(validRoomId);
  } else {
    try {
      const snap = await getDocs(collection(db, 'rooms', validRoomId, 'members'));
      allMembers = snap.docs.map((d) => mapMemberDoc(d.id, d.data()));
    } catch (err) {
      if (!isPermissionDeniedError(err)) {
        handleFirestoreError(
          err,
          OperationType.LIST,
          `rooms/${validRoomId}/members`
        );
      }
      const seen = new Map<string, RoomMemberRecord>();
      for (const cand of candidateCodes) {
        try {
          const qSnap = await getDocs(
            query(
              collection(db, 'rooms', validRoomId, 'members'),
              where('roomCode', '==', cand)
            )
          );
          for (const d of qSnap.docs) {
            seen.set(d.id, mapMemberDoc(d.id, d.data()));
          }
        } catch {
          // Candidate query denied; continue checking others.
        }
      }
      allMembers = Array.from(seen.values());
    }
  }

  const subcollections: readonly SyncSubcollectionName[] = [
    'joinRequests',
    'memberHistory',
    'messages',
    'presence',
  ];

  const defaultListSub = async (
    sub: SyncSubcollectionName
  ): Promise<SubcollectionCodeDoc[]> => {
    try {
      const snap = await getDocs(collection(db, 'rooms', validRoomId, sub));
      return snap.docs.map((d) => ({
        subcollection: sub,
        id: d.id,
        roomCode: typeof d.data().roomCode === 'string' ? d.data().roomCode : '',
      }));
    } catch (err) {
      if (!isPermissionDeniedError(err)) {
        handleFirestoreError(
          err,
          OperationType.LIST,
          `rooms/${validRoomId}/${sub}`
        );
      }
      const seen = new Map<string, SubcollectionCodeDoc>();
      for (const cand of candidateCodes) {
        try {
          const qSnap = await getDocs(
            query(
              collection(db, 'rooms', validRoomId, sub),
              where('roomCode', '==', cand)
            )
          );
          for (const d of qSnap.docs) {
            seen.set(d.id, {
              subcollection: sub,
              id: d.id,
              roomCode:
                typeof d.data().roomCode === 'string' ? d.data().roomCode : cand,
            });
          }
        } catch {
          // Candidate query denied; continue.
        }
      }
      return Array.from(seen.values());
    }
  };

  const subDocsNested = await Promise.all(
    subcollections.map((sub) =>
      deps?.listSubcollectionDocs
        ? deps.listSubcollectionDocs(validRoomId, sub, candidateCodes)
        : defaultListSub(sub)
    )
  );
  const subDocsToSync = subDocsNested
    .flat()
    .filter((item) => item.roomCode !== targetCode);

  const validRanks =
    roomMeta?.ranks && roomMeta.ranks.length > 0
      ? normalizeRanksList(roomMeta.ranks)
      : [...DEFAULT_ROOM_RANKS];

  const defaultBatcher = makeFirestoreBatchCommitter();
  const allocateDocId = deps?.allocateDocId ?? defaultBatcher.allocateDocId;
  const commitBatchOps = deps?.commitBatchOps ?? defaultBatcher.commitBatchOps;
  const saveLocalSession = deps?.saveLocalCreatorSession ?? saveCreatorRoomSession;

  const proofsPath = `rooms/${validRoomId}/creatorProofs`;
  const membersPath = `rooms/${validRoomId}/members`;

  const creatorMember = allMembers.find((m) => m.isCreator) ?? null;
  const resolvedRoomName =
    roomMeta?.name?.trim() || userRoomMeta?.roomName?.trim() || validRoomId;

  const coreGroup: RoomSettingsBatchOp[] = [];
  if (roomMeta && roomMeta.code !== targetCode) {
    const roomProofId = allocateDocId(proofsPath);
    coreGroup.push(
      {
        kind: 'set',
        collectionPath: proofsPath,
        docId: roomProofId,
        data: {
          creatorToken,
          action: 'update_room_settings',
          targetId: validRoomId,
          ts: '__SERVER_TIMESTAMP__',
        },
      },
      {
        kind: 'update',
        collectionPath: 'rooms',
        docId: validRoomId,
        data: {
          name: resolvedRoomName,
          description: roomMeta.description
            ? roomMeta.description
            : '__DELETE_FIELD__',
          code: targetCode,
          ranks: validRanks,
          proofId: roomProofId,
          updatedAt: '__SERVER_TIMESTAMP__',
        },
      },
      {
        kind: 'update',
        collectionPath: 'roomSearch',
        docId: validRoomId,
        data: {
          name: resolvedRoomName,
          description: roomMeta.description
            ? roomMeta.description
            : '__DELETE_FIELD__',
          ranks: validRanks,
          updatedAt: '__SERVER_TIMESTAMP__',
        },
      }
    );
  }

  if (
    !input.skipCallerRoomSync &&
    targetUserRoomsUid &&
    userRoomMeta?.exists !== false
  ) {
    coreGroup.push({
      kind: 'set',
      collectionPath: `users/${targetUserRoomsUid}/rooms`,
      docId: validRoomId,
      data: {
        roomId: validRoomId,
        roomName: resolvedRoomName,
        role: 'creator',
        roomCode: targetCode,
        creatorToken,
        ...(creatorMember?.id || userRoomMeta?.memberId
          ? { memberId: creatorMember?.id || userRoomMeta?.memberId }
          : {}),
        memberName:
          creatorMember?.name || userRoomMeta?.memberName || 'منشئ الغرفة',
        rank: validRanks[0],
        updatedAt: '__SERVER_TIMESTAMP__',
      },
    });
  }

  const membersNeedingSync = allMembers.filter(
    (m) =>
      m.roomCode !== targetCode ||
      (roomMeta?.ranks && roomMeta.ranks.length > 0 && !validRanks.includes(m.rank))
  );

  const memberGroups: RoomSettingsBatchOp[][] = membersNeedingSync.map((m) => {
    const proofId = allocateDocId(proofsPath);
    const safeRank = validRanks.includes(m.rank)
      ? m.rank
      : validRanks[validRanks.length - 1];
    return [
      {
        kind: 'set',
        collectionPath: proofsPath,
        docId: proofId,
        data: {
          creatorToken,
          action: 'update_member_rank',
          targetId: m.id,
          ts: '__SERVER_TIMESTAMP__',
        },
      },
      {
        kind: 'update',
        collectionPath: membersPath,
        docId: m.id,
        data: {
          rank: safeRank,
          roomCode: targetCode,
          proofId,
          updatedAt: '__SERVER_TIMESTAMP__',
        },
      },
    ];
  });

  const primaryBatches = splitOpGroupsIntoBatches(
    [coreGroup, ...memberGroups].filter((g) => g.length > 0)
  );
  for (const batchOps of primaryBatches) {
    await commitBatchOps(batchOps);
  }

  for (let i = 0; i < subDocsToSync.length; i += 400) {
    const chunk = subDocsToSync.slice(i, i + 400);
    await commitBatchOps(
      chunk.map((item) => ({
        kind: 'update' as const,
        collectionPath: `rooms/${validRoomId}/${item.subcollection}`,
        docId: item.id,
        data: { roomCode: targetCode },
      }))
    );
  }

  if (!input.skipCallerRoomSync) {
    saveLocalSession({
      roomId: validRoomId,
      roomName: resolvedRoomName,
      code: targetCode,
      creatorToken,
      creatorMemberId:
        creatorMember?.id || userRoomMeta?.memberId || '',
      creatorName:
        creatorMember?.name || userRoomMeta?.memberName || 'منشئ الغرفة',
      ranks: validRanks,
    });
  }

  return {
    roomId: validRoomId,
    code: targetCode,
    updatedMembersCount: membersNeedingSync.length,
    updatedRecordsCount: subDocsToSync.length,
    totalMembersCount: allMembers.length,
  };
}

export function sortMessagesChronologically(
  messages: RoomMessageRecord[]
): RoomMessageRecord[] {
  return [...messages].sort((a, b) => {
    const ta = a.ts ? a.ts.getTime() : Number.MAX_SAFE_INTEGER;
    const tb = b.ts ? b.ts.getTime() : Number.MAX_SAFE_INTEGER;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}

// One mapping for every message read (fetch, subscribe, single-doc reads):
// sender identity, avatar, media, reply target and edited flag.
function mapMessageDoc(
  id: string,
  data: Record<string, unknown>
): RoomMessageRecord {
  return {
    id,
    senderName: typeof data.senderName === 'string' ? data.senderName : '',
    senderRank: typeof data.senderRank === 'string' ? data.senderRank : null,
    memberId: typeof data.memberId === 'string' ? data.memberId : null,
    ...(typeof data.senderUid === 'string'
      ? { senderUid: data.senderUid }
      : {}),
    ...extractSenderAvatarFields(data),
    text: typeof data.text === 'string' ? data.text : '',
    ...extractMessageMediaFields(data),
    ...(typeof data.replyToMessageId === 'string'
      ? { replyToMessageId: data.replyToMessageId }
      : {}),
    ...(data.edited === true ? { edited: true } : {}),
    ...(Array.isArray(data.mentions)
      ? {
          mentions: (data.mentions as unknown[]).filter(
            (m): m is string => typeof m === 'string'
          ),
        }
      : {}),
    ts: toDateOrNull(data.ts),
  };
}

type MessageReadResult =
  | { status: 'found'; message: RoomMessageRecord }
  | { status: 'missing' }
  | { status: 'denied' };

// SPEC-ROOMUX R3.1: single-message read shared by edit / delete / reply.
// 'denied' is NOT an error: the messages `allow get` rule is
// creator/developer only, so a plain member cannot read one message doc
// directly. In that case the caller skips its friendly client-side check
// and lets the server rules enforce the action (exists() on create,
// senderUid / creatorUid on update/delete). Any other read error surfaces.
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
  const path = `rooms/${roomId}/messages/${messageId}`;
  try {
    const message = deps?.readMessage
      ? await deps.readMessage(roomId, messageId)
      : await (async () => {
          const snap = await getDoc(doc(db, 'rooms', roomId, 'messages', messageId));
          if (!snap.exists()) return null;
          return mapMessageDoc(snap.id, snap.data());
        })();
    return message ? { status: 'found', message } : { status: 'missing' };
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      return { status: 'denied' };
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

// Preserves full message history: never uses limit() and never deletes messages.
export async function fetchRoomMessages(
  roomId: string,
  roomCode: string,
  deps?: {
    readRoomDoc?: (roomId: string) => Promise<{ code?: string } | null>;
    queryMessagesByCode?: (
      roomId: string,
      code: string
    ) => Promise<RoomMessageRecord[]>;
  }
): Promise<RoomMessageRecord[]> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }

  try {
    const roomDoc = deps?.readRoomDoc
      ? await deps.readRoomDoc(validRoomId)
      : await (async () => {
          const snap = await getDoc(doc(db, 'rooms', validRoomId));
          if (!snap.exists()) return null;
          const data = snap.data();
          return {
            code: typeof data.code === 'string' ? data.code : '',
          };
        })();

    if (!roomDoc) {
      throw new Error('الغرفة غير موجودة.');
    }
    const liveCode =
      typeof roomDoc.code === 'string' ? normalizeRoomCode(roomDoc.code) : '';
    if (!liveCode || liveCode !== code) {
      throw new Error('الرمز غير صحيح');
    }
  } catch (roomReadErr) {
    if (
      roomReadErr instanceof Error &&
      (roomReadErr.message === 'الرمز غير صحيح' ||
        roomReadErr.message === 'الغرفة غير موجودة.')
    ) {
      throw roomReadErr;
    }
    if (!isPermissionDeniedError(roomReadErr)) {
      handleFirestoreError(
        roomReadErr,
        OperationType.GET,
        `rooms/${validRoomId}`
      );
    }
  }

  const path = `rooms/${validRoomId}/messages`;

  try {
    const messages = deps?.queryMessagesByCode
      ? await deps.queryMessagesByCode(validRoomId, code)
      : await (async () => {
          const q = query(collection(db, path), where('roomCode', '==', code));
          const snapshot = await getDocs(q);
          return snapshot.docs.map((docSnap) =>
            mapMessageDoc(docSnap.id, docSnap.data())
          );
        })();
    return sortMessagesChronologically(messages);
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      throw new Error('الرمز غير صحيح');
    }
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

// Real-time full-history subscription: never uses limit().
export function subscribeRoomMessages(
  roomId: string,
  roomCode: string,
  onMessages: (messages: RoomMessageRecord[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${validRoomId}/messages`;

  const q = query(collection(db, path), where('roomCode', '==', code));

  return onSnapshot(
    q,
    (snapshot) => {
      const messages: RoomMessageRecord[] = snapshot.docs.map((docSnap) =>
        mapMessageDoc(docSnap.id, docSnap.data())
      );
      onMessages(sortMessagesChronologically(messages));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
          return;
        }
        throw wrapped;
      }
    }
  );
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
}

export async function sendRoomMessage(
  roomId: string,
  roomCode: string,
  input: SendMessageInput,
  deps?: SendRoomMessageDeps
): Promise<{ messageId: string }> {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  const senderName = input.senderName.trim();
  const senderRank = input.senderRank.trim();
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
  if (!senderRank || senderRank.length > MESSAGE_CONSTRAINTS.senderRankMaxLength) {
    throw new Error('الرتبة غير صالحة.');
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
    input.mediaThumbUrl !== undefined;

  let mediaFields: {
    mediaType: RoomMediaType;
    mediaUrl: string;
    mediaThumbUrl?: string;
  } | null = null;

  if (hasAnyMediaInput) {
    if (input.mediaType !== 'image' && input.mediaType !== 'video') {
      throw new Error('نوع الوسائط غير مدعوم (image أو video فقط).');
    }
    const safeUrl = sanitizeHttpsMediaUrl(input.mediaUrl);
    if (!safeUrl) {
      throw new Error('رابط الوسائط غير صالح (يجب أن يبدأ بـ https://).');
    }
    let safeThumbUrl: string | undefined;
    if (input.mediaThumbUrl !== undefined) {
      if (input.mediaType !== 'video') {
        throw new Error('صورة المعاينة متاحة لرسائل الفيديو فقط.');
      }
      safeThumbUrl = sanitizeHttpsMediaUrl(input.mediaThumbUrl);
      if (!safeThumbUrl) {
        throw new Error('رابط صورة المعاينة غير صالح (يجب أن يبدأ بـ https://).');
      }
    }
    mediaFields = {
      mediaType: input.mediaType,
      mediaUrl: safeUrl,
      ...(safeThumbUrl ? { mediaThumbUrl: safeThumbUrl } : {}),
    };
  }

  if (!text && !mediaFields) {
    throw new Error('يرجى كتابة نص الرسالة أو إرفاق صورة أو فيديو.');
  }

  // SPEC-ROOMUX R3.1: a reply quotes its direct target only, by id. The
  // lookup is scoped to THIS room's messages subcollection, so an id from
  // another room (or another collection) reads as missing. A 'denied'
  // read (plain member, see tryReadMessageRecord) skips the friendly
  // check — the rules exists() on create is the backstop.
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

  const payload: Record<string, unknown> = {
    senderName,
    senderRank,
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
    ts: deps?.writeMessageDoc ? new Date() : serverTimestamp(),
  };

  if (deps?.writeMessageDoc) {
    const messageId = await deps.writeMessageDoc(validRoomId, payload);
    return { messageId };
  }

  const msgRef = doc(collection(db, 'rooms', validRoomId, 'messages'));
  const path = `rooms/${validRoomId}/messages/${msgRef.id}`;

  try {
    await setDoc(msgRef, payload);
    return { messageId: msgRef.id };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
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
}

// SPEC-ROOMUX R3.1: edit your own message's text only. The patch writes
// exactly { text, edited: true } — senderUid, ts, memberId and every
// other field are never written. A 'denied' read (plain member, see
// tryReadMessageRecord) skips the friendly ownership check; the rules
// owner-edit branch enforces it.
export async function editOwnMessage(
  roomId: string,
  roomCode: string,
  messageId: string,
  input: { text: string; mentions?: string[] },
  deps?: EditOwnMessageDeps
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
    throw new Error('يرجى كتابة نص الرسالة.');
  }
  if (text.length > MESSAGE_CONSTRAINTS.textMaxLength) {
    throw new Error(
      `الرسالة يجب ألا تتجاوز ${MESSAGE_CONSTRAINTS.textMaxLength} حرفاً.`
    );
  }

  const uid = deps?.getUid ? deps.getUid() : requireAuthenticatedUid();

  const read = await tryReadMessageRecord(validRoomId, trimmedMessageId, deps);
  if (read.status === 'missing') {
    throw new Error('الرسالة غير موجودة.');
  }
  if (read.status === 'found' && read.message.senderUid !== uid) {
    throw new Error('لا يمكنك تعديل هذه الرسالة.');
  }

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
  const path = `rooms/${validRoomId}/messages/${trimmedMessageId}`;
  try {
    if (deps?.updateMessage) {
      await deps.updateMessage(validRoomId, trimmedMessageId, patch);
    } else {
      await updateDoc(
        doc(db, 'rooms', validRoomId, 'messages', trimmedMessageId),
        patch
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface DeleteMessageDeps {
  getUid?: () => string;
  readMessage?: (
    roomId: string,
    messageId: string
  ) => Promise<RoomMessageRecord | null>;
  readRoom?: (roomId: string) => Promise<{ creatorUid?: string } | null>;
  deleteMessageDoc?: (roomId: string, messageId: string) => Promise<void>;
}

// SPEC-ROOMUX R3.1: delete a message for everyone — hard delete, no
// soft-delete field, no placeholder. Allowed for the message owner or
// the room creator. A 'denied' read (plain member, see
// tryReadMessageRecord) skips the friendly checks; the rules delete
// branch enforces owner / creator / developer.
export async function deleteMessage(
  roomId: string,
  roomCode: string,
  messageId: string,
  deps?: DeleteMessageDeps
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
          : await (async () => {
              const snap = await getDoc(doc(db, 'rooms', validRoomId));
              if (!snap.exists()) return null;
              const data = snap.data();
              return {
                creatorUid:
                  typeof data.creatorUid === 'string'
                    ? data.creatorUid
                    : undefined,
              };
            })();
        creatorUid = room?.creatorUid;
      } catch (error) {
        if (!isPermissionDeniedError(error)) {
          handleFirestoreError(
            error,
            OperationType.GET,
            `rooms/${validRoomId}`
          );
        }
      }
      isCreator = creatorUid !== undefined && creatorUid === uid;
    }
    if (!isOwner && !isCreator) {
      throw new Error('لا يمكنك حذف هذه الرسالة.');
    }
  }

  const path = `rooms/${validRoomId}/messages/${trimmedMessageId}`;
  try {
    if (deps?.deleteMessageDoc) {
      await deps.deleteMessageDoc(validRoomId, trimmedMessageId);
    } else {
      await deleteDoc(
        doc(db, 'rooms', validRoomId, 'messages', trimmedMessageId)
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export interface MarkRoomAsReadDeps {
  getUid?: () => string;
  writeRead?: (roomId: string, uid: string) => Promise<void>;
  nowMs?: number;
}

// SPEC-CHATAPI-1.0.0 §8 — users/{uid}/rooms/{roomId}.lastReadAt: the
// reader's watermark for the unread-mention badge. Written at most
// once per 30 seconds per room (SPEC §8); a skipped write still
// returns false so callers can tell. Never throws — a failed watermark
// must never break reading.
const lastReadWrites = new Map<string, number>();

export async function markRoomAsRead(
  roomId: string,
  uid: string,
  deps?: MarkRoomAsReadDeps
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
      await updateDoc(doc(db, 'users', trimmedUid, 'rooms', validRoomId), {
        lastReadAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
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
  input: {
    name: string;
    avatarType: AvatarType;
    avatarIcon?: string;
    avatarUrl?: string;
  }
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const trimmedMemberId = memberId.trim();
  const code = normalizeRoomCode(roomCode);
  const name = input.name.trim();
  if (!ROOM_CONSTRAINTS.idPattern.test(trimmedMemberId)) {
    throw new Error('معرّف العضوية غير صالح.');
  }
  if (!code) {
    throw new Error('الرمز غير صحيح');
  }
  if (!name || name.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
    throw new Error(
      `يجب أن يكون الاسم بين 1 و${MESSAGE_CONSTRAINTS.senderNameMaxLength} حرفاً.`
    );
  }

  const uid = requireAuthenticatedUid();
  const avatar = normalizeAvatarIdentity({
    avatarType: input.avatarType,
    avatarIcon: input.avatarIcon,
    avatarUrl: input.avatarUrl,
  });

  const path = `rooms/${validRoomId}/members/${trimmedMemberId}`;
  try {
    await updateDoc(doc(db, 'rooms', validRoomId, 'members', trimmedMemberId), {
      name,
      avatarType: avatar.avatarType,
      avatarIcon: avatar.avatarIcon,
      avatarUrl:
        avatar.avatarType === 'image' && avatar.avatarUrl
          ? avatar.avatarUrl
          : deleteField(),
      userId: uid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

function mapPresenceDoc(
  id: string,
  data: Record<string, unknown>
): RoomPresenceRecord {
  const avatar = extractAvatarFields(data);
  return {
    id,
    memberId: typeof data.memberId === 'string' ? data.memberId : id,
    uid: typeof data.uid === 'string' ? data.uid : '',
    name: typeof data.name === 'string' ? data.name : '',
    rank: typeof data.rank === 'string' ? data.rank : '',
    isCreator: Boolean(data.isCreator),
    isOnline: data.isOnline === true,
    ...avatar,
    roomCode: typeof data.roomCode === 'string' ? data.roomCode : '',
    lastSeen: toDateOrNull(data.lastSeen),
  };
}

export interface RoomPresencePayload {
  memberId: string;
  name: string;
  rank: string;
  isCreator: boolean;
  isOnline: boolean;
  avatarType?: AvatarType;
  avatarIcon?: string;
  avatarUrl?: string;
}

export interface UpsertRoomPresenceDeps {
  getUid?: () => string;
  writePresence?: (
    path: string,
    payload: Record<string, unknown>
  ) => Promise<void>;
}

export async function upsertRoomPresence(
  roomId: string,
  roomCode: string,
  payload: RoomPresencePayload,
  deps?: UpsertRoomPresenceDeps
): Promise<void> {
  const validRoomId = assertValidRoomId(roomId);
  const memberId = payload.memberId.trim();
  const code = normalizeRoomCode(roomCode);
  const name = payload.name.trim();
  const rank = payload.rank.trim() || 'عضو';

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
    avatarType: payload.avatarType,
    avatarIcon: payload.avatarIcon,
    avatarUrl: payload.avatarUrl,
  });

  const path = `rooms/${validRoomId}/presence/${memberId}`;
  const docPayload: Record<string, unknown> = {
    memberId,
    uid,
    name,
    rank,
    isCreator: Boolean(payload.isCreator),
    isOnline: Boolean(payload.isOnline),
    avatarType: avatar.avatarType,
    avatarIcon: avatar.avatarIcon,
    ...(avatar.avatarType === 'image' && avatar.avatarUrl
      ? { avatarUrl: avatar.avatarUrl }
      : {}),
    roomCode: code,
    lastSeen: deps?.writePresence ? new Date() : serverTimestamp(),
  };

  try {
    if (deps?.writePresence) {
      await deps.writePresence(path, docPayload);
    } else {
      await setDoc(doc(db, 'rooms', validRoomId, 'presence', memberId), docPayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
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
  onPresences: (presences: RoomPresenceRecord[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const validRoomId = assertValidRoomId(roomId);
  const code = normalizeRoomCode(roomCode);
  const path = `rooms/${validRoomId}/presence`;
  const q = query(
    collection(db, path),
    where('roomCode', '==', code),
    limit(200)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      onPresences(
        snapshot.docs.map((docSnap) => mapPresenceDoc(docSnap.id, docSnap.data()))
      );
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
          return;
        }
        throw wrapped;
      }
    }
  );
}
