import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
  type DocumentReference,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { upsertUserRoomEntry, type UserRoomRecord } from './auth';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CREATOR_ROOMS_STORAGE_KEY = 'apps_showcase_creator_rooms_v1';
const VISITOR_SESSIONS_STORAGE_KEY = 'apps_showcase_visitor_sessions_v1';

export const DEFAULT_ROOM_RANKS = ['قائد', 'نائب', 'مشرف', 'عضو'] as const;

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
  codeMinLength: 1,
  codeMaxLength: 64,
  ranksMinCount: 1,
  ranksMaxCount: 20,
  rankMaxLength: 40,
} as const;

export const MESSAGE_CONSTRAINTS = {
  senderNameMinLength: 1,
  senderNameMaxLength: 60,
  senderRankMaxLength: 40,
  textMinLength: 1,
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
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface JoinRequestRecord {
  id: string;
  name: string;
  requestedRank: string;
  createdAt: Date | null;
}

export interface JoinDecisionRecord {
  requestId: string;
  memberId: string | null;
  name: string;
  rank: string;
  status: 'approved' | 'rejected';
  roomCode?: string;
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
  text: string;
  ts: Date | null;
}

export interface SendMessageInput {
  senderName: string;
  senderRank: string;
  memberId: string;
  text: string;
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
        code: r.roomCode,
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
      map.set(local.roomId, local);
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
    const existingList = getCreatorRoomsFromStorage().filter(
      (item) => item.roomId !== session.roomId
    );
    const updated = [session, ...existingList];
    window.localStorage.setItem(CREATOR_ROOMS_STORAGE_KEY, JSON.stringify(updated));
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
    const raw = window.localStorage.getItem(VISITOR_SESSIONS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, VisitorRoomSession>) : {};
    parsed[session.roomId] = session;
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
  const code = input.code.trim();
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

    batch.set(creatorMemberRef, {
      name: creatorName,
      rank: creatorRank,
      status: 'approved',
      roomCode: code,
      preAllowed: true,
      isCreator: true,
      userId: creatorUid,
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

function mapMemberDoc(id: string, data: Record<string, unknown>): RoomMemberRecord {
  return {
    id,
    name: typeof data.name === 'string' ? data.name : '',
    rank: typeof data.rank === 'string' ? data.rank : '',
    status: data.status === 'removed' ? 'removed' : 'approved',
    roomCode: typeof data.roomCode === 'string' ? data.roomCode : undefined,
    preAllowed: Boolean(data.preAllowed),
    isCreator: Boolean(data.isCreator),
    createdAt: toDateOrNull(data.createdAt),
    updatedAt: toDateOrNull(data.updatedAt),
  };
}

export async function verifyRoomCodeAndFetchMembers(
  roomId: string,
  roomCode: string
): Promise<RoomMemberRecord[]> {
  const validRoomId = assertValidRoomId(roomId);
  const code = roomCode.trim();
  if (!code) {
    throw new Error('يرجى إدخال رمز الدخول الصحيح.');
  }
  const path = `rooms/${validRoomId}/members`;
  try {
    const q = query(collection(db, path), where('roomCode', '==', code));
    const snapshot = await getDocs(q);
    return snapshot.docs
      .map((docSnap) => mapMemberDoc(docSnap.id, docSnap.data()))
      .sort((a, b) => {
        const ta = a.createdAt ? a.createdAt.getTime() : 0;
        const tb = b.createdAt ? b.createdAt.getTime() : 0;
        return ta - tb;
      });
  } catch (error) {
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

export type SubmitJoinResult =
  | { kind: 'pre_approved'; member: RoomMemberRecord }
  | { kind: 'pending'; requestId: string };

export async function submitJoinRequest(
  roomId: string,
  roomCode: string,
  visitorName: string,
  requestedRank: string,
  roomName?: string
): Promise<SubmitJoinResult> {
  const uid = requireAuthenticatedUid();
  const validRoomId = assertValidRoomId(roomId);
  const code = roomCode.trim();
  const name = visitorName.trim();
  const rank = requestedRank.trim();

  if (!name || name.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
    throw new Error(
      `يجب أن يكون الاسم بين 1 و${MESSAGE_CONSTRAINTS.senderNameMaxLength} حرفاً.`
    );
  }
  if (!rank || rank.length > ROOM_CONSTRAINTS.rankMaxLength) {
    throw new Error('يرجى اختيار رتبة صالحة.');
  }

  const existingMembers = await verifyRoomCodeAndFetchMembers(validRoomId, code);
  const preAllowedMatch = findPreAllowedApprovedMember(existingMembers, name);
  if (preAllowedMatch) {
    await upsertUserRoomEntry(uid, {
      roomId: validRoomId,
      roomName: roomName?.trim() || validRoomId,
      role: 'member',
      roomCode: code,
      memberId: preAllowedMatch.id,
      memberName: preAllowedMatch.name,
      rank: preAllowedMatch.rank,
    });
    return { kind: 'pre_approved', member: preAllowedMatch };
  }

  const reqRef = doc(collection(db, 'rooms', validRoomId, 'joinRequests'));
  const path = `rooms/${validRoomId}/joinRequests/${reqRef.id}`;
  try {
    await setDoc(reqRef, {
      name,
      requestedRank: rank,
      roomCode: code,
      uid,
      createdAt: serverTimestamp(),
    });
    await upsertUserRoomEntry(uid, {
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
        roomCode: typeof data.roomCode === 'string' ? data.roomCode : undefined,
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
  onError?: (error: Error) => void
): Unsubscribe {
  const validRoomId = assertValidRoomId(roomId);
  const code = roomCode.trim();
  const path = `rooms/${validRoomId}/members`;
  const q = query(collection(db, path), where('roomCode', '==', code));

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
  const code = roomCode.trim();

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
    query(collection(db, reqPath), where('roomCode', '==', code)),
    (snapshot) => {
      rawRequests = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: typeof data.name === 'string' ? data.name : '',
          requestedRank:
            typeof data.requestedRank === 'string' ? data.requestedRank : '',
          createdAt: toDateOrNull(data.createdAt),
        };
      });
      emit();
    },
    (err) => handleErr(err, reqPath)
  );

  const decPath = `rooms/${validRoomId}/decisions`;
  const unsubDec = onSnapshot(
    query(collection(db, decPath), where('roomCode', '==', code)),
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
          roomCode: typeof data.roomCode === 'string' ? data.roomCode : undefined,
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
    query(collection(db, histPath), where('roomCode', '==', code)),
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

export async function approveJoinRequest(
  roomId: string,
  roomCode: string,
  creatorToken: string,
  request: JoinRequestRecord,
  chosenRank?: string
): Promise<{ memberId: string }> {
  const validRoomId = assertValidRoomId(roomId);
  const rank = (chosenRank || request.requestedRank).trim();
  const path = `rooms/${validRoomId}/decisions/${request.id}`;

  const decisionProofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
  const memberProofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
  const memberRef = doc(collection(db, 'rooms', validRoomId, 'members'));
  const decisionRef = doc(db, 'rooms', validRoomId, 'decisions', request.id);
  const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));

  try {
    const batch = writeBatch(db);
    const ts = serverTimestamp();

    batch.set(decisionProofRef, {
      creatorToken,
      action: 'approve_request',
      targetId: request.id,
      ts,
    });
    batch.set(memberProofRef, {
      creatorToken,
      action: 'add_member',
      targetId: memberRef.id,
      ts,
    });
    batch.set(memberRef, {
      name: request.name,
      rank,
      status: 'approved',
      roomCode: roomCode.trim(),
      preAllowed: false,
      isCreator: false,
      proofId: memberProofRef.id,
      createdAt: ts,
      updatedAt: ts,
    });
    batch.set(decisionRef, {
      requestId: request.id,
      memberId: memberRef.id,
      name: request.name,
      rank,
      status: 'approved',
      roomCode: roomCode.trim(),
      proofId: decisionProofRef.id,
      ts,
    });
    batch.set(histRef, {
      memberId: memberRef.id,
      memberName: request.name,
      eventType: 'joined',
      rank,
      roomCode: roomCode.trim(),
      proofId: memberProofRef.id,
      ts,
    });

    await batch.commit();
    return { memberId: memberRef.id };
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
  const path = `rooms/${validRoomId}/decisions/${request.id}`;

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
      roomCode: roomCode.trim(),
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
      roomCode: roomCode.trim(),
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
      roomCode: roomCode.trim(),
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
      roomCode: roomCode.trim(),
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
      roomCode: roomCode.trim(),
      proofId: proofRef.id,
      ts,
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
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

export async function updateRoomSettings(
  input: UpdateRoomSettingsInput
): Promise<UpdateRoomSettingsResult> {
  const validRoomId = assertValidRoomId(input.roomId);
  const oldCode = input.oldCode.trim();
  const newCode = input.code.trim();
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
  if (
    newCode.length < ROOM_CONSTRAINTS.codeMinLength ||
    newCode.length > ROOM_CONSTRAINTS.codeMaxLength
  ) {
    throw new Error(
      `يجب أن يكون رمز الدخول بين ${ROOM_CONSTRAINTS.codeMinLength} و${ROOM_CONSTRAINTS.codeMaxLength} حرفاً.`
    );
  }

  const existingMembers = await verifyRoomCodeAndFetchMembers(validRoomId, oldCode);
  const codeChanged = newCode !== oldCode;

  let codeSyncRefs: DocumentReference[] = [];
  if (codeChanged) {
    const subcollections = ['joinRequests', 'decisions', 'memberHistory', 'messages'] as const;
    const snapshots = await Promise.all(
      subcollections.map((sub) =>
        getDocs(
          query(
            collection(db, 'rooms', validRoomId, sub),
            where('roomCode', '==', oldCode)
          )
        )
      )
    );
    codeSyncRefs = snapshots.flatMap((snap) => snap.docs.map((d) => d.ref));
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

  const creatorUid = requireAuthenticatedUid();
  const path = `rooms/${validRoomId}`;
  try {
    const batch = writeBatch(db);
    const ts = serverTimestamp();

    const roomProofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
    batch.set(roomProofRef, {
      creatorToken,
      action: 'update_room_settings',
      targetId: validRoomId,
      ts,
    });

    batch.update(doc(db, 'rooms', validRoomId), {
      name,
      description: description ? description : deleteField(),
      code: newCode,
      ranks,
      proofId: roomProofRef.id,
      updatedAt: ts,
    });

    batch.update(doc(db, 'roomSearch', validRoomId), {
      name,
      description: description ? description : deleteField(),
      ranks,
      updatedAt: ts,
    });

    // Sync creator member record and user room directory.
    const creatorRank = ranks[0];
    batch.set(doc(db, 'users', creatorUid, 'rooms', validRoomId), {
      roomId: validRoomId,
      roomName: name,
      role: 'creator',
      roomCode: newCode,
      creatorToken,
      ...(creatorMemberId ? { memberId: creatorMemberId } : {}),
      memberName: creatorName,
      rank: creatorRank,
      updatedAt: ts,
    });

    if (creatorMember && (creatorMember.rank !== creatorRank || codeChanged)) {
      const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
      batch.set(proofRef, {
        creatorToken,
        action: 'update_member_rank',
        targetId: creatorMember.id,
        ts,
      });
      batch.update(doc(db, 'rooms', validRoomId, 'members', creatorMember.id), {
        rank: creatorRank,
        roomCode: newCode,
        proofId: proofRef.id,
        updatedAt: ts,
      });
      if (creatorMember.rank !== creatorRank) {
        const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));
        batch.set(histRef, {
          memberId: creatorMember.id,
          memberName: creatorMember.name,
          eventType: 'rank_changed',
          rank: creatorRank,
          previousRank: creatorMember.rank,
          roomCode: newCode,
          proofId: proofRef.id,
          ts,
        });
      }
    }

    const handledExistingIds = new Set<string>();

    // Match existing active pre-allowed members with desired list.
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
        if (nextRank !== existingMember.rank || codeChanged) {
          const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
          batch.set(proofRef, {
            creatorToken,
            action: 'update_member_rank',
            targetId: existingMember.id,
            ts,
          });
          batch.update(
            doc(db, 'rooms', validRoomId, 'members', existingMember.id),
            {
              rank: nextRank,
              roomCode: newCode,
              proofId: proofRef.id,
              updatedAt: ts,
            }
          );
          if (nextRank !== existingMember.rank) {
            const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));
            batch.set(histRef, {
              memberId: existingMember.id,
              memberName: existingMember.name,
              eventType: 'rank_changed',
              rank: nextRank,
              previousRank: existingMember.rank,
              roomCode: newCode,
              proofId: proofRef.id,
              ts,
            });
          }
        }
      } else {
        // Creator removed this member from the allowed list -> set status to removed.
        const safeRank = ranks.includes(existingMember.rank)
          ? existingMember.rank
          : ranks[ranks.length - 1];
        const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
        batch.set(proofRef, {
          creatorToken,
          action: 'remove_member',
          targetId: existingMember.id,
          ts,
        });
        batch.update(
          doc(db, 'rooms', validRoomId, 'members', existingMember.id),
          {
            status: 'removed',
            rank: safeRank,
            roomCode: newCode,
            proofId: proofRef.id,
            updatedAt: ts,
          }
        );
        const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));
        batch.set(histRef, {
          memberId: existingMember.id,
          memberName: existingMember.name,
          eventType: 'removed',
          rank: safeRank,
          roomCode: newCode,
          proofId: proofRef.id,
          ts,
        });
      }
    }

    // Sync any non-pre-allowed approved members or removed records if rank was deleted or code changed.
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
        const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
        batch.set(proofRef, {
          creatorToken,
          action: 'update_member_rank',
          targetId: m.id,
          ts,
        });
        batch.update(doc(db, 'rooms', validRoomId, 'members', m.id), {
          preAllowed: true,
          rank: desiredMatch.rank,
          roomCode: newCode,
          proofId: proofRef.id,
          updatedAt: ts,
        });
        if (desiredMatch.rank !== m.rank) {
          const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));
          batch.set(histRef, {
            memberId: m.id,
            memberName: m.name,
            eventType: 'rank_changed',
            rank: desiredMatch.rank,
            previousRank: m.rank,
            roomCode: newCode,
            proofId: proofRef.id,
            ts,
          });
        }
        continue;
      }

      const rankWasRemoved = !ranks.includes(m.rank);
      const targetRank = rankWasRemoved ? ranks[ranks.length - 1] : m.rank;
      if (codeChanged || (m.status === 'approved' && rankWasRemoved)) {
        const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
        batch.set(proofRef, {
          creatorToken,
          action: 'update_member_rank',
          targetId: m.id,
          ts,
        });
        batch.update(doc(db, 'rooms', validRoomId, 'members', m.id), {
          rank: targetRank,
          roomCode: newCode,
          proofId: proofRef.id,
          updatedAt: ts,
        });
        if (m.status === 'approved' && rankWasRemoved) {
          const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));
          batch.set(histRef, {
            memberId: m.id,
            memberName: m.name,
            eventType: 'rank_changed',
            rank: targetRank,
            previousRank: m.rank,
            roomCode: newCode,
            proofId: proofRef.id,
            ts,
          });
        }
      }
    }

    // Add newly requested allowed members.
    for (const draft of desiredAllowed) {
      if (handledExistingIds.has(draft.name.toLowerCase())) {
        continue;
      }
      const proofRef = doc(collection(db, 'rooms', validRoomId, 'creatorProofs'));
      const memberRef = doc(collection(db, 'rooms', validRoomId, 'members'));
      const histRef = doc(collection(db, 'rooms', validRoomId, 'memberHistory'));

      batch.set(proofRef, {
        creatorToken,
        action: 'add_member',
        targetId: memberRef.id,
        ts,
      });
      batch.set(memberRef, {
        name: draft.name,
        rank: draft.rank,
        status: 'approved',
        roomCode: newCode,
        preAllowed: true,
        isCreator: false,
        proofId: proofRef.id,
        createdAt: ts,
        updatedAt: ts,
      });
      batch.set(histRef, {
        memberId: memberRef.id,
        memberName: draft.name,
        eventType: 'joined',
        rank: draft.rank,
        roomCode: newCode,
        proofId: proofRef.id,
        ts,
      });
    }

    await batch.commit();

    // Sync roomCode across existing messages, requests, decisions, and history in chunks.
    for (let i = 0; i < codeSyncRefs.length; i += 400) {
      const chunkBatch = writeBatch(db);
      const chunk = codeSyncRefs.slice(i, i + 400);
      for (const ref of chunk) {
        chunkBatch.update(ref, { roomCode: newCode });
      }
      await chunkBatch.commit();
    }

    saveCreatorRoomSession({
      roomId: validRoomId,
      roomName: name,
      code: newCode,
      creatorToken,
      creatorMemberId,
      creatorName,
      ranks,
    });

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
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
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

// Preserves full message history: never uses limit() and never deletes messages.
export async function fetchRoomMessages(
  roomId: string,
  roomCode: string
): Promise<RoomMessageRecord[]> {
  const validRoomId = assertValidRoomId(roomId);
  const code = roomCode.trim();
  if (!code) {
    throw new Error('يرجى إدخال رمز الدخول الصحيح.');
  }
  const path = `rooms/${validRoomId}/messages`;

  try {
    const q = query(collection(db, path), where('roomCode', '==', code));
    const snapshot = await getDocs(q);
    const messages: RoomMessageRecord[] = snapshot.docs.map((docSnap) => {
      const data = docSnap.data();
      return {
        id: docSnap.id,
        senderName: typeof data.senderName === 'string' ? data.senderName : '',
        senderRank:
          typeof data.senderRank === 'string' ? data.senderRank : null,
        memberId: typeof data.memberId === 'string' ? data.memberId : null,
        text: typeof data.text === 'string' ? data.text : '',
        ts: toDateOrNull(data.ts),
      };
    });
    return sortMessagesChronologically(messages);
  } catch (error) {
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
  const code = roomCode.trim();
  const path = `rooms/${validRoomId}/messages`;

  const q = query(collection(db, path), where('roomCode', '==', code));

  return onSnapshot(
    q,
    (snapshot) => {
      const messages: RoomMessageRecord[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          senderName:
            typeof data.senderName === 'string' ? data.senderName : '',
          senderRank:
            typeof data.senderRank === 'string' ? data.senderRank : null,
          memberId: typeof data.memberId === 'string' ? data.memberId : null,
          text: typeof data.text === 'string' ? data.text : '',
          ts: toDateOrNull(data.ts),
        };
      });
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

export async function sendRoomMessage(
  roomId: string,
  roomCode: string,
  input: SendMessageInput
): Promise<{ messageId: string }> {
  const validRoomId = assertValidRoomId(roomId);
  const code = roomCode.trim();
  const senderName = input.senderName.trim();
  const senderRank = input.senderRank.trim();
  const memberId = input.memberId.trim();
  const text = input.text.trim();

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
  if (
    text.length < MESSAGE_CONSTRAINTS.textMinLength ||
    text.length > MESSAGE_CONSTRAINTS.textMaxLength
  ) {
    throw new Error(
      `يجب أن يكون نص الرسالة بين ${MESSAGE_CONSTRAINTS.textMinLength} و${MESSAGE_CONSTRAINTS.textMaxLength} حرفاً.`
    );
  }

  const senderUid = requireAuthenticatedUid();
  const msgRef = doc(collection(db, 'rooms', validRoomId, 'messages'));
  const path = `rooms/${validRoomId}/messages/${msgRef.id}`;

  try {
    await setDoc(msgRef, {
      senderName,
      senderRank,
      memberId,
      senderUid,
      text,
      roomCode: code,
      ts: serverTimestamp(),
    });
    return { messageId: msgRef.id };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
