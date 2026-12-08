import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  UserAccountStatus,
  UserProfileRecord,
  UserRoomRole,
} from './auth';
import {
  clearVisitorSessionForRoom,
  extractMessageMediaFields,
  normalizeRoomCode,
  removeCreatorRoomSession,
  sortMessagesChronologically,
  updateRoomSettings,
  type RoomMessageRecord,
} from './rooms';

export type DeveloperLogAction =
  | 'delete_room'
  | 'delete_message'
  | 'suspend_user'
  | 'reactivate_user'
  | 'update_room_settings';

export interface DeveloperRoomSummary {
  roomId: string;
  name: string;
  description: string | null;
  code: string;
  creatorToken: string;
  creatorUid: string | null;
  creatorName: string;
  creatorUsername: string | null;
  ranks: string[];
  memberCount: number;
  totalMemberRecords: number;
  messageCount: number;
  createdAt: Date | null;
  allowedMembers: Array<{ id: string; name: string; rank: string }>;
}

export interface DeveloperUserRoomLink {
  roomId: string;
  roomName: string;
  role: UserRoomRole;
  rank?: string;
}

export interface DeveloperUserSummary {
  uid: string;
  username: string;
  usernameLower: string;
  displayName: string;
  isDeveloper: boolean;
  status: UserAccountStatus;
  createdAt: Date | null;
  rooms: DeveloperUserRoomLink[];
}

export interface DeveloperLogRecord {
  id: string;
  developerUid: string;
  developerUsername: string;
  action: DeveloperLogAction;
  targetType: 'room' | 'message' | 'user';
  targetId: string;
  targetLabel: string;
  details: string | null;
  ts: Date | null;
}

export interface DeveloperDashboardStats {
  totalRooms: number;
  totalAccounts: number;
  totalMessages: number;
}

export interface DeveloperDashboardData {
  stats: DeveloperDashboardStats;
  rooms: DeveloperRoomSummary[];
  accounts: DeveloperUserSummary[];
  logs: DeveloperLogRecord[];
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

function truncateText(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function formatDeveloperActionLabel(action: DeveloperLogAction): string {
  switch (action) {
    case 'delete_room':
      return 'حذف غرفة';
    case 'delete_message':
      return 'حذف رسالة';
    case 'suspend_user':
      return 'إيقاف حساب';
    case 'reactivate_user':
      return 'إعادة تفعيل حساب';
    case 'update_room_settings':
      return 'تعديل إعدادات غرفة';
  }
}

export function filterDeveloperRooms(
  rooms: DeveloperRoomSummary[],
  queryText: string
): DeveloperRoomSummary[] {
  const needle = queryText.trim().toLowerCase();
  if (!needle) return rooms;
  return rooms.filter((room) => {
    if (room.name.toLowerCase().includes(needle)) return true;
    if (room.roomId.toLowerCase().includes(needle)) return true;
    if (room.creatorName.toLowerCase().includes(needle)) return true;
    if (room.creatorUsername?.toLowerCase().includes(needle)) return true;
    return false;
  });
}

export function filterDeveloperAccounts(
  accounts: DeveloperUserSummary[],
  queryText: string
): DeveloperUserSummary[] {
  const needle = queryText.trim().toLowerCase();
  if (!needle) return accounts;
  return accounts.filter((account) => {
    if (account.username.toLowerCase().includes(needle)) return true;
    if (account.displayName.toLowerCase().includes(needle)) return true;
    if (account.rooms.some((r) => r.roomName.toLowerCase().includes(needle))) {
      return true;
    }
    return false;
  });
}

export function computeDeveloperStats(
  rooms: DeveloperRoomSummary[],
  accounts: DeveloperUserSummary[]
): DeveloperDashboardStats {
  return {
    totalRooms: rooms.length,
    totalAccounts: accounts.length,
    totalMessages: rooms.reduce((sum, r) => sum + r.messageCount, 0),
  };
}

export async function fetchDeveloperDashboardData(): Promise<DeveloperDashboardData> {
  let usersSnap;
  try {
    usersSnap = await getDocs(query(collection(db, 'users'), limit(300)));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'users');
  }

  let roomsSnap;
  try {
    roomsSnap = await getDocs(query(collection(db, 'rooms'), limit(300)));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'rooms');
  }

  let logsSnap;
  try {
    logsSnap = await getDocs(
      query(collection(db, 'developerLogs'), orderBy('ts', 'desc'), limit(200))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'developerLogs');
  }

  const usersById = new Map<
    string,
    {
      uid: string;
      username: string;
      usernameLower: string;
      displayName: string;
      isDeveloper: boolean;
      status: UserAccountStatus;
      createdAt: Date | null;
    }
  >();

  for (const docSnap of usersSnap.docs) {
    const data = docSnap.data();
    const uid = typeof data.uid === 'string' ? data.uid : docSnap.id;
    usersById.set(uid, {
      uid,
      username: typeof data.username === 'string' ? data.username : '',
      usernameLower:
        typeof data.usernameLower === 'string' ? data.usernameLower : '',
      displayName: typeof data.displayName === 'string' ? data.displayName : '',
      isDeveloper: data.isDeveloper === true,
      status: data.status === 'suspended' ? 'suspended' : 'active',
      createdAt: toDateOrNull(data.createdAt),
    });
  }

  const existingRoomIds = new Set<string>(roomsSnap.docs.map((d) => d.id));
  const roomNamesById = new Map<string, string>();
  for (const d of roomsSnap.docs) {
    const data = d.data();
    roomNamesById.set(d.id, typeof data.name === 'string' ? data.name : d.id);
  }

  const rooms: DeveloperRoomSummary[] = await Promise.all(
    roomsSnap.docs.map(async (roomDoc) => {
      const data = roomDoc.data();
      const roomId = roomDoc.id;
      const creatorUid =
        typeof data.creatorUid === 'string' && data.creatorUid.trim()
          ? data.creatorUid
          : null;
      const creatorUser = creatorUid ? usersById.get(creatorUid) : undefined;

      let membersSnap;
      try {
        membersSnap = await getDocs(
          query(collection(db, 'rooms', roomId, 'members'), limit(500))
        );
      } catch (error) {
        handleFirestoreError(
          error,
          OperationType.LIST,
          `rooms/${roomId}/members`
        );
      }

      let messageCount = 0;
      try {
        const countSnap = await getCountFromServer(
          collection(db, 'rooms', roomId, 'messages')
        );
        messageCount = countSnap.data().count;
      } catch (error) {
        handleFirestoreError(
          error,
          OperationType.LIST,
          `rooms/${roomId}/messages`
        );
      }

      let creatorMemberName: string | null = null;
      let approvedCount = 0;
      const allowedMembers: Array<{ id: string; name: string; rank: string }> =
        [];

      for (const mDoc of membersSnap.docs) {
        const m = mDoc.data();
        const isCreator = m.isCreator === true;
        const status = m.status === 'removed' ? 'removed' : 'approved';
        const mName = typeof m.name === 'string' ? m.name : '';
        const mRank = typeof m.rank === 'string' ? m.rank : '';

        if (isCreator && mName) {
          creatorMemberName = mName;
        }
        if (status === 'approved') {
          approvedCount += 1;
          if (!isCreator && m.preAllowed === true && mName) {
            allowedMembers.push({
              id: mDoc.id,
              name: mName,
              rank: mRank,
            });
          }
        }
      }

      const rawRanks = Array.isArray(data.ranks)
        ? data.ranks.filter(
            (r): r is string => typeof r === 'string' && r.trim().length > 0
          )
        : [];

      const creatorName =
        creatorUser?.displayName ||
        creatorMemberName ||
        creatorUser?.username ||
        'منشئ غير معروف';

      return {
        roomId,
        name: typeof data.name === 'string' ? data.name : roomId,
        description:
          typeof data.description === 'string' && data.description.length > 0
            ? data.description
            : null,
        code: typeof data.code === 'string' ? data.code : '',
        creatorToken:
          typeof data.creatorToken === 'string' ? data.creatorToken : '',
        creatorUid,
        creatorName,
        creatorUsername: creatorUser?.username ?? null,
        ranks: rawRanks,
        memberCount: approvedCount,
        totalMemberRecords: membersSnap.size,
        messageCount,
        createdAt: toDateOrNull(data.createdAt),
        allowedMembers,
      };
    })
  );

  rooms.sort((a, b) => {
    const ta = a.createdAt ? a.createdAt.getTime() : 0;
    const tb = b.createdAt ? b.createdAt.getTime() : 0;
    return tb - ta;
  });

  const accounts: DeveloperUserSummary[] = await Promise.all(
    Array.from(usersById.values()).map(async (user) => {
      let userRoomsSnap;
      try {
        userRoomsSnap = await getDocs(
          query(collection(db, 'users', user.uid, 'rooms'), limit(150))
        );
      } catch (error) {
        handleFirestoreError(
          error,
          OperationType.LIST,
          `users/${user.uid}/rooms`
        );
      }

      const userRoomLinks: DeveloperUserRoomLink[] = [];
      for (const rDoc of userRoomsSnap.docs) {
        const d = rDoc.data();
        const rId = typeof d.roomId === 'string' ? d.roomId : rDoc.id;
        if (!existingRoomIds.has(rId)) {
          continue;
        }
        const roleRaw = d.role;
        const role: UserRoomRole =
          roleRaw === 'creator' ||
          roleRaw === 'member' ||
          roleRaw === 'pending' ||
          roleRaw === 'rejected' ||
          roleRaw === 'removed'
            ? roleRaw
            : 'member';
        userRoomLinks.push({
          roomId: rId,
          roomName:
            roomNamesById.get(rId) ||
            (typeof d.roomName === 'string' ? d.roomName : rId),
          role,
          rank: typeof d.rank === 'string' ? d.rank : undefined,
        });
      }

      return {
        ...user,
        rooms: userRoomLinks,
      };
    })
  );

  accounts.sort((a, b) => {
    if (a.isDeveloper !== b.isDeveloper) return a.isDeveloper ? -1 : 1;
    const ta = a.createdAt ? a.createdAt.getTime() : 0;
    const tb = b.createdAt ? b.createdAt.getTime() : 0;
    return tb - ta;
  });

  const logs: DeveloperLogRecord[] = logsSnap.docs.map((d) => {
    const data = d.data();
    const rawAction = data.action;
    const action: DeveloperLogAction =
      rawAction === 'delete_room' ||
      rawAction === 'delete_message' ||
      rawAction === 'suspend_user' ||
      rawAction === 'reactivate_user' ||
      rawAction === 'update_room_settings'
        ? rawAction
        : 'update_room_settings';
    const rawTargetType = data.targetType;
    const targetType: 'room' | 'message' | 'user' =
      rawTargetType === 'room' ||
      rawTargetType === 'message' ||
      rawTargetType === 'user'
        ? rawTargetType
        : 'room';

    return {
      id: d.id,
      developerUid:
        typeof data.developerUid === 'string' ? data.developerUid : '',
      developerUsername:
        typeof data.developerUsername === 'string'
          ? data.developerUsername
          : '',
      action,
      targetType,
      targetId: typeof data.targetId === 'string' ? data.targetId : '',
      targetLabel: typeof data.targetLabel === 'string' ? data.targetLabel : '',
      details:
        typeof data.details === 'string' && data.details.length > 0
          ? data.details
          : null,
      ts: toDateOrNull(data.ts),
    };
  });

  return {
    stats: computeDeveloperStats(rooms, accounts),
    rooms,
    accounts,
    logs,
  };
}

export async function fetchDeveloperRoomMessages(
  roomId: string
): Promise<RoomMessageRecord[]> {
  const path = `rooms/${roomId}/messages`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(1000)));
    const list: RoomMessageRecord[] = snap.docs.map((docSnap) => {
      const data = docSnap.data();
      return {
        id: docSnap.id,
        senderName: typeof data.senderName === 'string' ? data.senderName : '',
        senderRank:
          typeof data.senderRank === 'string' ? data.senderRank : null,
        memberId: typeof data.memberId === 'string' ? data.memberId : null,
        text: typeof data.text === 'string' ? data.text : '',
        ...extractMessageMediaFields(data),
        ts: toDateOrNull(data.ts),
      };
    });
    return sortMessagesChronologically(list);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function developerDeleteMessage(input: {
  roomId: string;
  roomName: string;
  message: RoomMessageRecord;
  developer: UserProfileRecord;
}): Promise<void> {
  const { roomId, roomName, message, developer } = input;
  const path = `rooms/${roomId}/messages/${message.id}`;

  try {
    const batch = writeBatch(db);
    const ts = serverTimestamp();

    batch.delete(doc(db, 'rooms', roomId, 'messages', message.id));

    const mediaSummary =
      message.mediaType === 'video'
        ? '[مقطع فيديو]'
        : message.mediaType === 'image'
          ? '[صورة]'
          : '';
    const detailBody = message.text
      ? message.mediaType
        ? `${mediaSummary} ${message.text}`
        : message.text
      : mediaSummary;

    const logRef = doc(collection(db, 'developerLogs'));
    batch.set(logRef, {
      developerUid: developer.uid,
      developerUsername: developer.username,
      action: 'delete_message',
      targetType: 'message',
      targetId: message.id,
      targetLabel: truncateText(
        `${message.senderName || 'مرسل'} في ${roomName}`,
        160
      ),
      details: truncateText(`نص الرسالة المحذوفة: ${detailBody}`, 400),
      ts,
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export type DeveloperRoomSubcollection =
  | 'messages'
  | 'members'
  | 'joinRequests'
  | 'decisions'
  | 'memberHistory'
  | 'creatorProofs'
  | 'presence';

export type DeveloperBatchOp =
  | {
      kind: 'set';
      collectionPath: string;
      docId: string;
      data: Record<string, unknown>;
    }
  | {
      kind: 'update';
      collectionPath: string;
      docId: string;
      data: Record<string, unknown>;
    }
  | {
      kind: 'delete';
      collectionPath: string;
      docId: string;
    };

export interface DeveloperPartialFailure {
  scope: string;
  message: string;
  remainingCount?: number;
}

export interface DeveloperDeleteRoomResult {
  status: 'completed' | 'partial_failure';
  roomId: string;
  auditLogId: string;
  partialAuditLogId: string | null;
  deletedCounts: Record<string, number>;
  expectedCounts: Record<string, number | null>;
  remainingCounts: Record<string, number>;
  totalDeleted: number;
  failures: DeveloperPartialFailure[];
}

export interface DeveloperDeleteRoomDeps {
  allocateDocId?: (collectionPath: string) => string;
  commitBatchOps?: (ops: DeveloperBatchOp[]) => Promise<void>;
  countSubcollection?: (
    roomId: string,
    subcollection: DeveloperRoomSubcollection
  ) => Promise<number>;
  listSubcollectionPage?: (
    roomId: string,
    subcollection: DeveloperRoomSubcollection,
    pageSize: number
  ) => Promise<string[]>;
  userRoomExists?: (uid: string, roomId: string) => Promise<boolean>;
  clearLocalRoomCaches?: (roomId: string) => void;
}

export interface DeveloperUpdateRoomSettingsResult {
  status: 'completed' | 'partial_failure';
  roomId: string;
  auditLogId: string | null;
  partialAuditLogId: string | null;
  syncedUserRoomCount: number;
  failures: DeveloperPartialFailure[];
}

export interface DeveloperUpdateRoomSettingsDeps {
  runUpdateRoomSettings?: typeof updateRoomSettings;
  allocateDocId?: (collectionPath: string) => string;
  commitBatchOps?: (ops: DeveloperBatchOp[]) => Promise<void>;
  userRoomExists?: (uid: string, roomId: string) => Promise<boolean>;
}

const DEVELOPER_DELETE_SUBCOLLECTIONS: readonly DeveloperRoomSubcollection[] = [
  'messages',
  'members',
  'joinRequests',
  'decisions',
  'memberHistory',
  'creatorProofs',
  'presence',
];

const DEVELOPER_DELETE_PAGE_SIZE = 400;
const DEVELOPER_SYNC_FIRST_CHUNK_SIZE = 399;
const DEVELOPER_SYNC_CHUNK_SIZE = 400;

function resolveDeveloperBatchData(
  data: Record<string, unknown>
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    resolved[key] = value === '__SERVER_TIMESTAMP__' ? serverTimestamp() : value;
  }
  return resolved;
}

function makeDefaultDeveloperBatcher(): {
  allocateDocId: (collectionPath: string) => string;
  commitBatchOps: (ops: DeveloperBatchOp[]) => Promise<void>;
} {
  return {
    allocateDocId: (collectionPath) => doc(collection(db, collectionPath)).id,
    commitBatchOps: async (ops) => {
      if (ops.length === 0) return;
      const batch = writeBatch(db);
      for (const op of ops) {
        const ref = doc(db, op.collectionPath, op.docId);
        if (op.kind === 'set') {
          batch.set(ref, resolveDeveloperBatchData(op.data));
        } else if (op.kind === 'update') {
          batch.update(ref, resolveDeveloperBatchData(op.data));
        } else {
          batch.delete(ref);
        }
      }
      await batch.commit();
    },
  };
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return String(err ?? 'خطأ غير معروف');
}

export async function developerDeleteRoom(
  input: {
    room: DeveloperRoomSummary;
    accounts: DeveloperUserSummary[];
    developer: UserProfileRecord;
  },
  deps?: DeveloperDeleteRoomDeps
): Promise<DeveloperDeleteRoomResult> {
  const { room, accounts, developer } = input;
  const path = `rooms/${room.roomId}`;

  const defaultBatcher = makeDefaultDeveloperBatcher();
  const allocateDocId = deps?.allocateDocId ?? defaultBatcher.allocateDocId;
  const commitBatchOps = deps?.commitBatchOps ?? defaultBatcher.commitBatchOps;

  const countSubcollection =
    deps?.countSubcollection ??
    (async (roomId: string, sub: DeveloperRoomSubcollection) => {
      const snap = await getCountFromServer(
        collection(db, 'rooms', roomId, sub)
      );
      return snap.data().count;
    });

  const listSubcollectionPage =
    deps?.listSubcollectionPage ??
    (async (
      roomId: string,
      sub: DeveloperRoomSubcollection,
      pageSize: number
    ) => {
      const snap = await getDocs(
        query(collection(db, 'rooms', roomId, sub), limit(pageSize))
      );
      return snap.docs.map((d) => d.id);
    });

  const userRoomExists =
    deps?.userRoomExists ??
    (async (uid: string, roomId: string) => {
      const snap = await getDoc(doc(db, 'users', uid, 'rooms', roomId));
      return snap.exists();
    });

  const clearLocalCaches =
    deps?.clearLocalRoomCaches ??
    ((roomId: string) => {
      removeCreatorRoomSession(roomId);
      clearVisitorSessionForRoom(roomId);
    });

  // 1. Atomic first mutation: delete room + search listing AND write the audit log together.
  //    If this fails, nothing in Firestore has been modified yet.
  const auditLogId = allocateDocId('developerLogs');
  try {
    await commitBatchOps([
      {
        kind: 'delete',
        collectionPath: 'rooms',
        docId: room.roomId,
      },
      {
        kind: 'delete',
        collectionPath: 'roomSearch',
        docId: room.roomId,
      },
      {
        kind: 'set',
        collectionPath: 'developerLogs',
        docId: auditLogId,
        data: {
          developerUid: developer.uid,
          developerUsername: developer.username,
          action: 'delete_room',
          targetType: 'room',
          targetId: room.roomId,
          targetLabel: truncateText(room.name, 160),
          details: truncateText(
            `حذف الغرفة (${room.roomId}) — المنشئ: ${room.creatorName} · الأعضاء: ${room.memberCount} · الرسائل: ${room.messageCount}`,
            400
          ),
          ts: '__SERVER_TIMESTAMP__',
        },
      },
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }

  clearLocalCaches(room.roomId);

  const deletedCounts: Record<string, number> = {};
  const expectedCounts: Record<string, number | null> = {};
  const remainingCounts: Record<string, number> = {};
  const failures: DeveloperPartialFailure[] = [];

  // 2. Paginate subcollection deletions until each subcollection is completely empty,
  //    then verify remaining counts.
  for (const sub of DEVELOPER_DELETE_SUBCOLLECTIONS) {
    deletedCounts[sub] = 0;
    expectedCounts[sub] = null;
    remainingCounts[sub] = 0;

    try {
      expectedCounts[sub] = await countSubcollection(room.roomId, sub);
    } catch (error) {
      failures.push({
        scope: sub,
        message: `تعذر قراءة عدد عناصر ${sub}: ${extractErrorMessage(error)}`,
      });
    }

    let subFailed = false;
    const seenSignatures = new Set<string>();

    while (true) {
      let pageIds: string[];
      try {
        pageIds = await listSubcollectionPage(
          room.roomId,
          sub,
          DEVELOPER_DELETE_PAGE_SIZE
        );
      } catch (error) {
        subFailed = true;
        failures.push({
          scope: sub,
          message: `تعذر جلب صفحة الحذف من ${sub}: ${extractErrorMessage(error)}`,
        });
        break;
      }

      if (pageIds.length === 0) {
        break;
      }

      const signature = pageIds.join(',');
      if (seenSignatures.has(signature)) {
        subFailed = true;
        failures.push({
          scope: sub,
          message: `توقف حذف ${sub} بسبب تكرار نفس الصفحة دون نقصان.`,
        });
        break;
      }
      seenSignatures.add(signature);

      try {
        await commitBatchOps(
          pageIds.map((docId) => ({
            kind: 'delete' as const,
            collectionPath: `rooms/${room.roomId}/${sub}`,
            docId,
          }))
        );
        deletedCounts[sub] += pageIds.length;
      } catch (error) {
        subFailed = true;
        failures.push({
          scope: sub,
          message: `فشل حذف دفعة من ${sub}: ${extractErrorMessage(error)}`,
        });
        break;
      }
    }

    try {
      const remaining = await countSubcollection(room.roomId, sub);
      remainingCounts[sub] = remaining;
      if (remaining > 0) {
        const existingFailure = failures.find((f) => f.scope === sub);
        if (existingFailure) {
          existingFailure.remainingCount = remaining;
        } else {
          failures.push({
            scope: sub,
            message: `تبقى ${remaining} عنصر في ${sub} بعد انتهاء الحذف.`,
            remainingCount: remaining,
          });
        }
      }
    } catch (error) {
      if (!subFailed) {
        failures.push({
          scope: sub,
          message: `تعذر التحقق من فراغ ${sub}: ${extractErrorMessage(error)}`,
        });
      }
    }
  }

  // 3. Clean up user directory references without throwing on partial failure.
  deletedCounts.userRooms = 0;
  remainingCounts.userRooms = 0;

  const candidateUids = new Set<string>();
  if (room.creatorUid) {
    candidateUids.add(room.creatorUid);
  }
  for (const acc of accounts) {
    if (acc.rooms.some((r) => r.roomId === room.roomId)) {
      candidateUids.add(acc.uid);
    }
  }

  const userRoomUidsToDelete: string[] = [];
  for (const uid of candidateUids) {
    try {
      if (await userRoomExists(uid, room.roomId)) {
        userRoomUidsToDelete.push(uid);
      }
    } catch (error) {
      remainingCounts.userRooms += 1;
      failures.push({
        scope: 'userRooms',
        message: `تعذر التحقق من سجل الغرفة للحساب (${uid}): ${extractErrorMessage(error)}`,
        remainingCount: 1,
      });
    }
  }

  expectedCounts.userRooms = userRoomUidsToDelete.length;

  for (
    let i = 0;
    i < userRoomUidsToDelete.length;
    i += DEVELOPER_DELETE_PAGE_SIZE
  ) {
    const chunk = userRoomUidsToDelete.slice(i, i + DEVELOPER_DELETE_PAGE_SIZE);
    try {
      await commitBatchOps(
        chunk.map((uid) => ({
          kind: 'delete' as const,
          collectionPath: `users/${uid}/rooms`,
          docId: room.roomId,
        }))
      );
      deletedCounts.userRooms += chunk.length;
    } catch (error) {
      remainingCounts.userRooms += chunk.length;
      failures.push({
        scope: 'userRooms',
        message: `فشل حذف روابط الغرفة من حسابات المستخدمين: ${extractErrorMessage(error)}`,
        remainingCount: chunk.length,
      });
    }
  }

  const totalDeleted = Object.values(deletedCounts).reduce(
    (sum, n) => sum + n,
    0
  );

  // 4. Record any partial failure explicitly in developerLogs and return structured status
  //    instead of throwing after the parent room was already deleted.
  let partialAuditLogId: string | null = null;
  if (failures.length > 0) {
    const failureSummary = failures
      .map((f) =>
        f.remainingCount !== undefined
          ? `${f.scope} (متبقي ${f.remainingCount})`
          : f.scope
      )
      .join('، ');
    try {
      const nextLogId = allocateDocId('developerLogs');
      await commitBatchOps([
        {
          kind: 'set',
          collectionPath: 'developerLogs',
          docId: nextLogId,
          data: {
            developerUid: developer.uid,
            developerUsername: developer.username,
            action: 'delete_room',
            targetType: 'room',
            targetId: room.roomId,
            targetLabel: truncateText(room.name, 160),
            details: truncateText(
              `فشل جزئي أثناء تنظيف بقايا الغرفة (${room.roomId}) في: ${failureSummary}`,
              400
            ),
            ts: '__SERVER_TIMESTAMP__',
          },
        },
      ]);
      partialAuditLogId = nextLogId;
    } catch {
      // Best-effort follow-up log; initial auditLogId was already persisted in Batch 0.
    }
  }

  return {
    status: failures.length > 0 ? 'partial_failure' : 'completed',
    roomId: room.roomId,
    auditLogId,
    partialAuditLogId,
    deletedCounts,
    expectedCounts,
    remainingCounts,
    totalDeleted,
    failures,
  };
}

export async function developerSetAccountStatus(input: {
  targetUser: DeveloperUserSummary;
  nextStatus: UserAccountStatus;
  developer: UserProfileRecord;
}): Promise<void> {
  const { targetUser, nextStatus, developer } = input;
  if (targetUser.uid === developer.uid || targetUser.isDeveloper) {
    throw new Error('لا يمكن إيقاف حساب المطور نفسه.');
  }

  const path = `users/${targetUser.uid}`;
  try {
    const batch = writeBatch(db);
    const ts = serverTimestamp();

    batch.update(doc(db, 'users', targetUser.uid), {
      status: nextStatus,
      updatedAt: ts,
    });

    const logRef = doc(collection(db, 'developerLogs'));
    batch.set(logRef, {
      developerUid: developer.uid,
      developerUsername: developer.username,
      action: nextStatus === 'suspended' ? 'suspend_user' : 'reactivate_user',
      targetType: 'user',
      targetId: targetUser.uid,
      targetLabel: truncateText(
        `${targetUser.displayName || targetUser.username} (@${targetUser.username})`,
        160
      ),
      details:
        nextStatus === 'suspended'
          ? 'تم إيقاف الحساب ومنعه من الدخول واستخدام الغرف.'
          : 'تمت إعادة تفعيل الحساب والسماح له بالدخول.',
      ts,
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function developerUpdateRoomSettings(
  input: {
    room: DeveloperRoomSummary;
    name: string;
    description: string;
    code: string;
    ranks: string[];
    allowedMembers: Array<{ id?: string; name: string; rank: string }>;
    accounts: DeveloperUserSummary[];
    developer: UserProfileRecord;
  },
  deps?: DeveloperUpdateRoomSettingsDeps
): Promise<DeveloperUpdateRoomSettingsResult> {
  const {
    room,
    name,
    description,
    code,
    ranks,
    allowedMembers,
    accounts,
    developer,
  } = input;

  const normalizedCode = normalizeRoomCode(code);
  const normalizedOldCode = normalizeRoomCode(room.code);
  const trimmedName = name.trim();

  const runUpdate = deps?.runUpdateRoomSettings ?? updateRoomSettings;
  await runUpdate({
    roomId: room.roomId,
    oldCode: normalizedOldCode,
    creatorToken: room.creatorToken,
    name,
    description,
    code: normalizedCode,
    ranks,
    allowedMembers,
    creatorUidOverride: room.creatorUid,
    skipCallerRoomSync: true,
  });

  const defaultBatcher = makeDefaultDeveloperBatcher();
  const allocateDocId = deps?.allocateDocId ?? defaultBatcher.allocateDocId;
  const commitBatchOps = deps?.commitBatchOps ?? defaultBatcher.commitBatchOps;
  const userRoomExists =
    deps?.userRoomExists ??
    (async (uid: string, roomId: string) => {
      const snap = await getDoc(doc(db, 'users', uid, 'rooms', roomId));
      return snap.exists();
    });

  const changes: string[] = [];
  if (trimmedName !== room.name) {
    changes.push(`الاسم: ${room.name} ← ${trimmedName}`);
  }
  if (normalizedCode !== normalizedOldCode) {
    changes.push('تغيير رمز الدخول');
  }
  if (description.trim() !== (room.description ?? '')) {
    changes.push('تحديث الوصف');
  }
  changes.push(`الرتب: ${ranks.length}`);

  const baseDetails = `تعديل إعدادات الغرفة (${changes.join(' · ')})`;

  const failures: DeveloperPartialFailure[] = [];
  const syncTargets: string[] = [];

  for (const acc of accounts) {
    if (acc.uid === room.creatorUid) continue;
    if (!acc.rooms.some((r) => r.roomId === room.roomId)) continue;
    try {
      if (await userRoomExists(acc.uid, room.roomId)) {
        syncTargets.push(acc.uid);
      }
    } catch (error) {
      failures.push({
        scope: 'userRooms',
        message: `تعذر قراءة سجل الغرفة للحساب (${acc.uid}): ${extractErrorMessage(error)}`,
        remainingCount: 1,
      });
    }
  }

  const syncOps: DeveloperBatchOp[] = syncTargets.map((uid) => ({
    kind: 'update',
    collectionPath: `users/${uid}/rooms`,
    docId: room.roomId,
    data: {
      roomName: trimmedName,
      roomCode: normalizedCode,
      updatedAt: '__SERVER_TIMESTAMP__',
    },
  }));

  let auditLogId: string | null = allocateDocId('developerLogs');
  let partialAuditLogId: string | null = null;
  let syncedUserRoomCount = 0;

  const firstChunk = syncOps.slice(0, DEVELOPER_SYNC_FIRST_CHUNK_SIZE);
  const remainingOps = syncOps.slice(DEVELOPER_SYNC_FIRST_CHUNK_SIZE);

  const buildLogOp = (id: string, detailsText: string): DeveloperBatchOp => ({
    kind: 'set',
    collectionPath: 'developerLogs',
    docId: id,
    data: {
      developerUid: developer.uid,
      developerUsername: developer.username,
      action: 'update_room_settings',
      targetType: 'room',
      targetId: room.roomId,
      targetLabel: truncateText(trimmedName, 160),
      details: truncateText(detailsText, 400),
      ts: '__SERVER_TIMESTAMP__',
    },
  });

  // Write the audit log IN THE SAME BATCH as the first sync chunk (not after sync).
  let auditLogPersisted = false;
  try {
    await commitBatchOps([buildLogOp(auditLogId, baseDetails), ...firstChunk]);
    auditLogPersisted = true;
    syncedUserRoomCount += firstChunk.length;
  } catch (error) {
    failures.push({
      scope: 'userRooms',
      message: `فشل مزامنة أول دفعة من سجلات الأعضاء: ${extractErrorMessage(error)}`,
      remainingCount: firstChunk.length,
    });
    // Room settings were already committed by updateRoomSettings; persist the audit log independently.
    try {
      const standaloneDetails = `${baseDetails} — فشل جزئي في مزامنة حسابات الأعضاء`;
      await commitBatchOps([buildLogOp(auditLogId, standaloneDetails)]);
      auditLogPersisted = true;
    } catch {
      auditLogId = null;
    }
  }

  for (let i = 0; i < remainingOps.length; i += DEVELOPER_SYNC_CHUNK_SIZE) {
    const chunk = remainingOps.slice(i, i + DEVELOPER_SYNC_CHUNK_SIZE);
    try {
      await commitBatchOps(chunk);
      syncedUserRoomCount += chunk.length;
    } catch (error) {
      failures.push({
        scope: 'userRooms',
        message: `فشل مزامنة دفعة من سجلات الأعضاء: ${extractErrorMessage(error)}`,
        remainingCount: chunk.length,
      });
    }
  }

  if (failures.length > 0 && auditLogPersisted && firstChunk.length > 0) {
    // If the initial batch succeeded and a later chunk (or pre-sync lookup) failed,
    // record the partial failure explicitly in developerLogs.
    const failedTotal = failures.reduce(
      (sum, f) => sum + (f.remainingCount ?? 1),
      0
    );
    const hasLookupOrLaterFailure =
      failures.length > 1 ||
      (failures.length === 1 && syncedUserRoomCount > 0);
    if (hasLookupOrLaterFailure) {
      try {
        const nextLogId = allocateDocId('developerLogs');
        await commitBatchOps([
          buildLogOp(
            nextLogId,
            `فشل جزئي في مزامنة سجلات الأعضاء بعد تعديل الغرفة (${room.roomId}) — العناصر المتأثرة: ${failedTotal}`
          ),
        ]);
        partialAuditLogId = nextLogId;
      } catch {
        // Best-effort follow-up log.
      }
    }
  }

  return {
    status: failures.length > 0 ? 'partial_failure' : 'completed',
    roomId: room.roomId,
    auditLogId,
    partialAuditLogId,
    syncedUserRoomCount,
    failures,
  };
}
