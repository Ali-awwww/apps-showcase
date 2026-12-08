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
  type DocumentReference,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  UserAccountStatus,
  UserProfileRecord,
  UserRoomRole,
} from './auth';
import {
  clearVisitorSessionForRoom,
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
      details: truncateText(`نص الرسالة المحذوفة: ${message.text}`, 400),
      ts,
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function developerDeleteRoom(input: {
  room: DeveloperRoomSummary;
  accounts: DeveloperUserSummary[];
  developer: UserProfileRecord;
}): Promise<void> {
  const { room, accounts, developer } = input;
  const path = `rooms/${room.roomId}`;

  try {
    const subcollections = [
      'messages',
      'members',
      'joinRequests',
      'decisions',
      'memberHistory',
      'creatorProofs',
    ] as const;

    const subSnaps = await Promise.all(
      subcollections.map((sub) =>
        getDocs(query(collection(db, 'rooms', room.roomId, sub), limit(1000)))
      )
    );

    const refsToDelete: DocumentReference[] = subSnaps.flatMap((snap) =>
      snap.docs.map((d) => d.ref)
    );

    const candidateUids = new Set<string>();
    if (room.creatorUid) {
      candidateUids.add(room.creatorUid);
    }
    for (const acc of accounts) {
      if (acc.rooms.some((r) => r.roomId === room.roomId)) {
        candidateUids.add(acc.uid);
      }
    }

    for (const uid of candidateUids) {
      const userRoomRef = doc(db, 'users', uid, 'rooms', room.roomId);
      const userRoomSnap = await getDoc(userRoomRef);
      if (userRoomSnap.exists()) {
        refsToDelete.push(userRoomRef);
      }
    }

    // Delete subcollection & user directory references in safe chunks.
    for (let i = 0; i < refsToDelete.length; i += 400) {
      const chunkBatch = writeBatch(db);
      const chunk = refsToDelete.slice(i, i + 400);
      for (const ref of chunk) {
        chunkBatch.delete(ref);
      }
      await chunkBatch.commit();
    }

    // Delete parent room, search listing, and write audit log atomically.
    const finalBatch = writeBatch(db);
    finalBatch.delete(doc(db, 'rooms', room.roomId));
    finalBatch.delete(doc(db, 'roomSearch', room.roomId));

    const logRef = doc(collection(db, 'developerLogs'));
    finalBatch.set(logRef, {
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
      ts: serverTimestamp(),
    });

    await finalBatch.commit();

    removeCreatorRoomSession(room.roomId);
    clearVisitorSessionForRoom(room.roomId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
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

export async function developerUpdateRoomSettings(input: {
  room: DeveloperRoomSummary;
  name: string;
  description: string;
  code: string;
  ranks: string[];
  allowedMembers: Array<{ id?: string; name: string; rank: string }>;
  accounts: DeveloperUserSummary[];
  developer: UserProfileRecord;
}): Promise<void> {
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

  await updateRoomSettings({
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

  // Sync updated roomName & roomCode for other user accounts that reference this room.
  try {
    const memberUserRoomRefs: DocumentReference[] = [];
    for (const acc of accounts) {
      if (acc.uid === room.creatorUid) continue;
      if (!acc.rooms.some((r) => r.roomId === room.roomId)) continue;
      const ref = doc(db, 'users', acc.uid, 'rooms', room.roomId);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        memberUserRoomRefs.push(ref);
      }
    }

    for (let i = 0; i < memberUserRoomRefs.length; i += 400) {
      const syncBatch = writeBatch(db);
      const chunk = memberUserRoomRefs.slice(i, i + 400);
      for (const ref of chunk) {
        syncBatch.update(ref, {
          roomName: name.trim(),
          roomCode: normalizedCode,
          updatedAt: serverTimestamp(),
        });
      }
      await syncBatch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/*/rooms/${room.roomId}`);
  }

  const logPath = 'developerLogs';
  try {
    const logRef = doc(collection(db, 'developerLogs'));
    const changes: string[] = [];
    if (name.trim() !== room.name) {
      changes.push(`الاسم: ${room.name} ← ${name.trim()}`);
    }
    if (normalizedCode !== normalizedOldCode) {
      changes.push('تغيير رمز الدخول');
    }
    if (description.trim() !== (room.description ?? '')) {
      changes.push('تحديث الوصف');
    }
    changes.push(`الرتب: ${ranks.length}`);

    const batch = writeBatch(db);
    batch.set(logRef, {
      developerUid: developer.uid,
      developerUsername: developer.username,
      action: 'update_room_settings',
      targetType: 'room',
      targetId: room.roomId,
      targetLabel: truncateText(name.trim(), 160),
      details: truncateText(
        `تعديل إعدادات الغرفة (${changes.join(' · ')})`,
        400
      ),
      ts: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, logPath);
  }
}
