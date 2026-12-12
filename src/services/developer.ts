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
import {
  apiFetch,
  ApiError,
  isoToDateOrNull,
  type ApiFetchDeps,
} from './apiClient';

export type DeveloperLogAction =
  | 'delete_room'
  | 'delete_message'
  | 'suspend_user'
  | 'reactivate_user'
  | 'delete_user'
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
  memberCount: number;
  totalMemberRecords: number;
  messageCount: number;
  createdAt: Date | null;
}

export interface DeveloperUserRoomLink {
  roomId: string;
  roomName: string;
  role: UserRoomRole;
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
  /** True count of rooms the user is in; may exceed rooms.length when capped. */
  roomsTotal: number;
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
  /** True when a section hit the 20-page follow cap and may be incomplete. */
  truncated: boolean;
}

// Dates leave the API as ISO strings (SPEC-D1 D2).
const toDateOrNull = isoToDateOrNull;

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
    case 'delete_user':
      return 'حذف حساب';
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

export async function fetchDeveloperDashboardData(
  deps?: ApiFetchDeps
): Promise<DeveloperDashboardData> {
  // SPEC-D1 S10: one GET /api/dev/dashboard replaces ~600 Firestore reads
  // (users 300 + rooms 300 + logs 200 + per-room members 500 + per-user
  // rooms 150). The server returns users/rooms/logs + per-room member
  // counts + per-user room links; the client derives the display fields
  // it used to compute locally. Known gaps vs the old shape (recorded
  // in BUILD-D1-1.0.0): messageCount is 0 (the server does not count
  // messages), creatorToken is '' (the server does not return it — the
  // settings API does not need it), and log details are null (no
  // details column on developer_logs). Per-user room links are served
  // since SPEC-DELUSER-ROOMS (rooms + roomsTotal per user row).
  //
  // S3 (spec §6.3): the dashboard is paginated per section (maxima
  // 300/300/200). The panel used to receive everything in one
  // response, so follow each section's cursor here until it reports
  // no more pages — capped at 20 pages per section so a runaway list
  // cannot loop forever; `truncated` tells the panel the list stopped
  // early. Sections that finish early are re-requested with limit=1
  // (their rows are discarded) so a follow-up fetch stays small.
  const MAX_DASHBOARD_PAGES = 20;
  const users: unknown[] = [];
  const roomsRaw: unknown[] = [];
  const logsRaw: unknown[] = [];
  let memberCounts: Record<string, number> = {};
  let truncated = false;
  const cursors: { users?: string; rooms?: string; logs?: string } = {};
  const pagesFetched = { users: 0, rooms: 0, logs: 0 };
  const pending = { users: true, rooms: true, logs: true };
  while (pending.users || pending.rooms || pending.logs) {
    const params = new URLSearchParams();
    params.set('users_limit', pending.users ? '300' : '1');
    params.set('rooms_limit', pending.rooms ? '300' : '1');
    params.set('logs_limit', pending.logs ? '200' : '1');
    if (cursors.users) params.set('users_cursor', cursors.users);
    if (cursors.rooms) params.set('rooms_cursor', cursors.rooms);
    if (cursors.logs) params.set('logs_cursor', cursors.logs);
    const payload = await apiFetch(`/api/dev/dashboard?${params.toString()}`, {
      ...deps,
    });
    if (pending.users && Array.isArray(payload.users)) users.push(...payload.users);
    if (pending.rooms && Array.isArray(payload.rooms)) roomsRaw.push(...payload.rooms);
    if (pending.logs && Array.isArray(payload.logs)) logsRaw.push(...payload.logs);
    if (payload.memberCounts && typeof payload.memberCounts === 'object') {
      memberCounts = { ...memberCounts, ...(payload.memberCounts as Record<string, number>) };
    }
    // A server without pagination (old build) reports no pages, so
    // the loop ends after the first fetch.
    const pagination = (payload.pagination ?? {}) as Record<
      string,
      { hasMore?: boolean; nextCursor?: string | null } | undefined
    >;
    for (const key of ['users', 'rooms', 'logs'] as const) {
      if (!pending[key]) continue;
      pagesFetched[key] += 1;
      const page = pagination[key];
      const next =
        page?.hasMore === true && typeof page.nextCursor === 'string'
          ? page.nextCursor
          : null;
      if (next) {
        if (pagesFetched[key] >= MAX_DASHBOARD_PAGES) {
          truncated = true;
          pending[key] = false;
        } else {
          cursors[key] = next;
        }
      } else {
        pending[key] = false;
      }
    }
  }

  const usersById = new Map<string, DeveloperUserSummary>();
  for (const u of users as Record<string, unknown>[]) {
    const uid = typeof u.uid === 'string' ? u.uid : '';
    const username = typeof u.username === 'string' ? u.username : '';
    const roomsRaw = Array.isArray(u.rooms)
      ? (u.rooms as Record<string, unknown>[])
      : [];
    const rooms: DeveloperUserRoomLink[] = roomsRaw
      .filter(
        (r) =>
          typeof r.roomId === 'string' &&
          r.roomId !== '' &&
          typeof r.roomName === 'string'
      )
      .map((r) => ({
        roomId: r.roomId as string,
        roomName: r.roomName as string,
        role:
          r.role === 'creator' ||
          r.role === 'member' ||
          r.role === 'pending' ||
          r.role === 'rejected' ||
          r.role === 'removed'
            ? (r.role as DeveloperUserRoomLink['role'])
            : 'member',
      }));
    usersById.set(uid, {
      uid,
      username,
      usernameLower: username.toLowerCase(),
      displayName: username,
      isDeveloper: u.isDeveloper === true,
      status: u.status === 'suspended' ? 'suspended' : 'active',
      createdAt: toDateOrNull(u.createdAt),
      rooms,
      roomsTotal:
        typeof u.roomsTotal === 'number' && Number.isFinite(u.roomsTotal)
          ? Math.max(0, Math.floor(u.roomsTotal))
          : rooms.length,
    });
  }

  const rooms: DeveloperRoomSummary[] = (
    roomsRaw as Record<string, unknown>[]
  ).map((r) => {
    const roomId = typeof r.id === 'string' ? r.id : '';
    const creatorUid =
      typeof r.creatorUid === 'string' && r.creatorUid.trim()
        ? r.creatorUid
        : null;
    const creatorUser = creatorUid ? usersById.get(creatorUid) : undefined;
    const count =
      typeof memberCounts[roomId] === 'number' ? memberCounts[roomId] : 0;
    return {
      roomId,
      name: typeof r.name === 'string' ? r.name : roomId,
      description:
        typeof r.description === 'string' && r.description.length > 0
          ? r.description
          : null,
      code: typeof r.code === 'string' ? r.code : '',
      creatorToken: '',
      creatorUid,
      creatorName: creatorUser?.username || 'منشئ غير معروف',
      creatorUsername: creatorUser?.username ?? null,
      memberCount: count,
      totalMemberRecords: count,
      messageCount: 0,
      createdAt: toDateOrNull(r.createdAt),
    };
  });
  rooms.sort((a, b) => {
    const ta = a.createdAt ? a.createdAt.getTime() : 0;
    const tb = b.createdAt ? b.createdAt.getTime() : 0;
    return tb - ta;
  });

  const accounts = Array.from(usersById.values());
  accounts.sort((a, b) => {
    if (a.isDeveloper !== b.isDeveloper) return a.isDeveloper ? -1 : 1;
    const ta = a.createdAt ? a.createdAt.getTime() : 0;
    const tb = b.createdAt ? b.createdAt.getTime() : 0;
    return tb - ta;
  });

  const mapAction = (raw: unknown): DeveloperLogAction => {
    switch (raw) {
      case 'dev-room-deleted':
      case 'delete_room': // legacy Firestore-era action, same meaning
        return 'delete_room';
      case 'dev-message-deleted':
      case 'delete_message':
        return 'delete_message';
      case 'dev-user-suspended':
      case 'suspend_user':
        return 'suspend_user';
      case 'dev-user-active':
      case 'reactivate_user':
        return 'reactivate_user';
      case 'dev-user-deleted':
      case 'dev-user-delete-partial':
      case 'delete_user':
        return 'delete_user';
      default:
        return 'update_room_settings';
    }
  };
  const logs: DeveloperLogRecord[] = (
    logsRaw as Record<string, unknown>[]
  ).map((d) => {
    const rawTargetType = d.targetType;
    const targetType: 'room' | 'message' | 'user' =
      rawTargetType === 'room' ||
      rawTargetType === 'message' ||
      rawTargetType === 'user'
        ? rawTargetType
        : 'room';
    return {
      id: typeof d.id === 'string' ? d.id : '',
      developerUid:
        typeof d.developerUid === 'string' ? d.developerUid : '',
      developerUsername:
        typeof d.developerUsername === 'string' ? d.developerUsername : '',
      action: mapAction(d.action),
      targetType,
      targetId: typeof d.targetId === 'string' ? d.targetId : '',
      targetLabel: typeof d.targetLabel === 'string' ? d.targetLabel : '',
      details: null,
      ts: toDateOrNull(d.ts),
    };
  });

  return {
    stats: computeDeveloperStats(rooms, accounts),
    rooms,
    accounts,
    logs,
    truncated,
  };
}

export interface DeveloperReportRecord {
  id: string;
  roomId: string;
  roomName: string;
  messageId: string;
  reporterName: string;
  reason: string;
  details: string | null;
  createdAt: Date | null;
  message: { senderName: string; text: string } | null;
}

export interface DeveloperReportsData {
  total: number;
  reports: DeveloperReportRecord[];
}

export function formatReportReasonLabel(reason: string): string {
  switch (reason) {
    case 'spam':
      return 'رسائل مزعجة';
    case 'abuse':
      return 'إساءة';
    case 'inappropriate':
      return 'محتوى غير لائق';
    case 'other':
      return 'سبب آخر';
    default:
      return reason || 'بلاغ';
  }
}

// GET /api/dev/reports — every room report, developer only, newest
// first; `total` feeds the tab badge.
export async function fetchDeveloperReports(
  deps?: ApiFetchDeps
): Promise<DeveloperReportsData> {
  const payload = await apiFetch('/api/dev/reports?limit=300', { ...deps });
  const rows = Array.isArray(payload.reports) ? payload.reports : [];
  const reports: DeveloperReportRecord[] = (
    rows as Record<string, unknown>[]
  ).map((r) => {
    const message =
      r.message && typeof r.message === 'object'
        ? (r.message as Record<string, unknown>)
        : null;
    return {
      id: typeof r.id === 'string' ? r.id : '',
      roomId: typeof r.roomId === 'string' ? r.roomId : '',
      roomName: typeof r.roomName === 'string' ? r.roomName : '',
      messageId: typeof r.messageId === 'string' ? r.messageId : '',
      reporterName: typeof r.reporterName === 'string' ? r.reporterName : '',
      reason: typeof r.reason === 'string' ? r.reason : '',
      details: typeof r.details === 'string' && r.details ? r.details : null,
      createdAt: toDateOrNull(r.createdAt),
      message: message
        ? {
            senderName:
              typeof message.senderName === 'string'
                ? message.senderName
                : '',
            text: typeof message.text === 'string' ? message.text : '',
          }
        : null,
    };
  });
  return {
    total:
      typeof payload.total === 'number' ? payload.total : reports.length,
    reports,
  };
}

// Global daily message limit + exempt accounts (developer only).
export interface DeveloperRoomBudget {
  roomId: string;
  name: string;
  dailyBudget: number | null;
  effectiveBudget: number;
  usedToday: number;
}

export interface DeveloperMessageLimitData {
  limit: number;
  exemptUids: string[];
  rooms: DeveloperRoomBudget[];
}

function parseMessageLimit(payload: Record<string, unknown>): DeveloperMessageLimitData {
  const rooms: DeveloperRoomBudget[] = Array.isArray(payload.rooms)
    ? (payload.rooms as unknown[]).flatMap((r) => {
        const row = r as Record<string, unknown> | null;
        if (!row || typeof row.roomId !== 'string') return [];
        return [{
          roomId: row.roomId,
          name: typeof row.name === 'string' ? row.name : row.roomId,
          dailyBudget: typeof row.dailyBudget === 'number' ? row.dailyBudget : null,
          effectiveBudget: typeof row.effectiveBudget === 'number' ? row.effectiveBudget : 2000,
          usedToday: typeof row.usedToday === 'number' ? row.usedToday : 0,
        }];
      })
    : [];
  return {
    limit: typeof payload.limit === 'number' ? payload.limit : 2000,
    exemptUids: Array.isArray(payload.exemptUids)
      ? payload.exemptUids.filter((x): x is string => typeof x === 'string')
      : [],
    rooms,
  };
}

export async function fetchDeveloperMessageLimit(
  deps?: ApiFetchDeps
): Promise<DeveloperMessageLimitData> {
  return parseMessageLimit(await apiFetch('/api/dev/message-limit', { ...deps }));
}

export async function updateDeveloperMessageLimit(
  input: {
    limit: number;
    exemptUids: string[];
    roomBudgets?: Array<{ roomId: string; budget: number | null }>;
  },
  deps?: ApiFetchDeps
): Promise<DeveloperMessageLimitData> {
  return parseMessageLimit(
    await apiFetch('/api/dev/message-limit', {
      method: 'PATCH',
      body: { limit: input.limit, exemptUids: input.exemptUids, roomBudgets: input.roomBudgets },
      ...deps,
    })
  );
}

export async function fetchDeveloperRoomMessages(
  roomId: string,
  deps?: ApiFetchDeps
): Promise<RoomMessageRecord[]> {
  const payload = await apiFetch(
    `/api/dev/rooms/${encodeURIComponent(roomId)}/messages?limit=1000`,
    { ...deps }
  );
  const rows = Array.isArray(payload.messages) ? payload.messages : [];
  const list: RoomMessageRecord[] = (
    rows as Record<string, unknown>[]
  ).map((m) => {
    // publicMessage nests media under `media`; flatten it for the
    // shared media extractor (which also sanitises the URL).
    const media =
      m.media && typeof m.media === 'object'
        ? (m.media as Record<string, unknown>)
        : {};
    return {
      id: typeof m.id === 'string' ? m.id : '',
      senderName: typeof m.senderName === 'string' ? m.senderName : '',
      memberId: typeof m.memberId === 'string' ? m.memberId : null,
      text: typeof m.text === 'string' ? m.text : '',
      ...extractMessageMediaFields({
        mediaType: media.mediaType,
        mediaUrl: media.mediaUrl,
        mediaThumbUrl: media.mediaThumbUrl,
        mediaDurationSec: media.mediaDurationSec,
      }),
      ts: toDateOrNull(m.ts),
    };
  });
  return sortMessagesChronologically(list);
}

export async function developerDeleteMessage(
  input: {
    roomId: string;
    roomName: string;
    message: RoomMessageRecord;
    developer: UserProfileRecord;
  },
  deps?: ApiFetchDeps
): Promise<void> {
  // SPEC-D1 S10: POST /api/dev/messages/delete — the server deletes the
  // message and writes the audit log (its logId is returned but the
  // client keeps the void contract; the dashboard reload shows it).
  await apiFetch('/api/dev/messages/delete', {
    method: 'POST',
    body: { roomId: input.roomId, messageId: input.message.id },
    ...deps,
  });
}

export type DeveloperRoomSubcollection =
  | 'messages'
  | 'members'
  | 'joinRequests'
  | 'decisions'
  | 'memberHistory'
  | 'creatorProofs'
  | 'presence'
  | 'reports';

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
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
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
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
}

const DEVELOPER_DELETE_SUBCOLLECTIONS: readonly DeveloperRoomSubcollection[] = [
  'messages',
  'members',
  'joinRequests',
  'decisions',
  'memberHistory',
  'creatorProofs',
  'presence',
  'reports',
];

const DEVELOPER_DELETE_PAGE_SIZE = 400;
const DEVELOPER_SYNC_FIRST_CHUNK_SIZE = 399;
const DEVELOPER_SYNC_CHUNK_SIZE = 400;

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

  // SPEC-D1 S10: without injected batch seams the delete runs through
  // POST /api/dev/rooms/delete — the server cascades every subcollection
  // + user_rooms in one call and returns the counts and the audit log
  // id. The partial-failure shape collapses: the server either deletes
  // the room or fails the request outright.
  if (!deps?.commitBatchOps) {
    const payload = await apiFetch('/api/dev/rooms/delete', {
      method: 'POST',
      body: { roomId: room.roomId },
      fetchImpl: deps?.fetchImpl,
      getIdToken: deps?.getIdToken,
    });
    removeCreatorRoomSession(room.roomId);
    clearVisitorSessionForRoom(room.roomId);
    const counts =
      payload.counts && typeof payload.counts === 'object'
        ? (payload.counts as Record<string, unknown>)
        : {};
    const deletedCounts: Record<string, number> = {};
    for (const sub of [...DEVELOPER_DELETE_SUBCOLLECTIONS, 'userRooms']) {
      deletedCounts[sub] =
        typeof counts[sub] === 'number' ? (counts[sub] as number) : 0;
    }
    const totalDeleted = Object.values(deletedCounts).reduce(
      (sum, n) => sum + n,
      0
    );
    return {
      status: 'completed',
      roomId: room.roomId,
      auditLogId:
        typeof payload.logId === 'string' ? payload.logId : '',
      partialAuditLogId: null,
      deletedCounts,
      expectedCounts: { ...deletedCounts },
      remainingCounts: Object.fromEntries(
        Object.keys(deletedCounts).map((k) => [k, 0])
      ),
      totalDeleted,
      failures: [],
    };
  }

  // Seam path (tests): the injected batcher drives the old multi-batch
  // delete with its partial-failure accounting.
  const path = `rooms/${room.roomId}`;
  const allocateDocId = deps.allocateDocId ?? (() => `log_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`);
  const commitBatchOps = deps.commitBatchOps;
  const countSubcollection = deps.countSubcollection;
  const listSubcollectionPage = deps.listSubcollectionPage;
  const userRoomExists = deps.userRoomExists;
  if (!countSubcollection || !listSubcollectionPage || !userRoomExists) {
    throw new Error('تعذر حذف الغرفة: نواقص في أدوات الحذف.');
  }

  const clearLocalCaches =
    deps.clearLocalRoomCaches ??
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
    // Seam path: the first (atomic) batch failed — nothing was
    // modified yet, so the error propagates unchanged.
    throw error;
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

export async function developerSetAccountStatus(
  input: {
    targetUser: DeveloperUserSummary;
    nextStatus: UserAccountStatus;
    developer: UserProfileRecord;
  },
  deps?: ApiFetchDeps
): Promise<void> {
  const { targetUser, nextStatus } = input;
  if (targetUser.uid === input.developer.uid || targetUser.isDeveloper) {
    throw new Error('لا يمكن إيقاف حساب المطور نفسه.');
  }
  // POST /api/dev/users/status — the server patches the status and
  // writes the audit log (action dev-user-<status>).
  await apiFetch('/api/dev/users/status', {
    method: 'POST',
    body: { uid: targetUser.uid, status: nextStatus },
    ...deps,
  });
}

export interface DeveloperDeleteUserResult {
  uid: string;
  username: string;
  counts: Record<string, number>;
  authDeleted: boolean;
  alreadyDeleted?: boolean;
  logId: string;
}

// Thrown when the server refuses the delete because the target created
// rooms (409). Carries the blocking rooms so the panel can name them.
export class DeveloperDeleteUserBlockedError extends Error {
  readonly rooms: Array<{ id: string; name: string }>;

  constructor(message: string, rooms: Array<{ id: string; name: string }>) {
    super(message);
    this.name = 'DeveloperDeleteUserBlockedError';
    this.rooms = rooms;
  }
}

export async function developerDeleteUser(
  input: {
    targetUser: DeveloperUserSummary;
    developer: UserProfileRecord;
  },
  deps?: ApiFetchDeps & { timeoutMs?: number }
): Promise<DeveloperDeleteUserResult> {
  const { targetUser } = input;
  if (targetUser.uid === input.developer.uid || targetUser.isDeveloper) {
    throw new Error('لا يمكن حذف حساب المطور نفسه.');
  }
  // DELETE /api/dev/users/:uid — the server cascades every D1 row +
  // the Firebase Auth login and writes the audit log. No body: the
  // target rides in the path, so a retry after a partial delete needs
  // nothing but the uid.
  // SPEC-DELUSER-FIX2 §5 slice 2 — the DELETE gets a 30 s deadline
  // (Ali's 2G round-trips run 5–10 s; 30 s leaves headroom for a
  // healthy slow delete while a hung one still surfaces). Tests may
  // pass a shorter timeoutMs through deps.
  let payload: Record<string, unknown>;
  try {
    payload = await apiFetch(
      `/api/dev/users/${encodeURIComponent(targetUser.uid)}`,
      {
        method: 'DELETE',
        ...deps,
        timeoutMs: deps?.timeoutMs ?? 30_000,
      }
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const roomsRaw = err.payload?.rooms;
      const rooms = Array.isArray(roomsRaw)
        ? (roomsRaw as Record<string, unknown>[])
            .filter(
              (r) => typeof r.id === 'string' && typeof r.name === 'string'
            )
            .map((r) => ({ id: r.id as string, name: r.name as string }))
        : [];
      throw new DeveloperDeleteUserBlockedError(err.message, rooms);
    }
    throw err;
  }
  const counts =
    payload.counts && typeof payload.counts === 'object'
      ? (payload.counts as Record<string, unknown>)
      : {};
  const numericCounts: Record<string, number> = {};
  for (const [k, v] of Object.entries(counts)) {
    numericCounts[k] = typeof v === 'number' ? v : 0;
  }
  return {
    uid: typeof payload.uid === 'string' ? payload.uid : targetUser.uid,
    username:
      typeof payload.username === 'string'
        ? payload.username
        : targetUser.username,
    counts: numericCounts,
    authDeleted: payload.authDeleted === true,
    ...(payload.alreadyDeleted === true ? { alreadyDeleted: true } : {}),
    logId: typeof payload.logId === 'string' ? payload.logId : '',
  };
}

export async function developerUpdateRoomSettings(
  input: {
    room: DeveloperRoomSummary;
    name: string;
    description: string;
    code: string;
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
    accounts,
    developer,
  } = input;

  const normalizedCode = normalizeRoomCode(code);
  const normalizedOldCode = normalizeRoomCode(room.code);
  const trimmedName = name.trim();

  const runUpdate = deps?.runUpdateRoomSettings ?? updateRoomSettings;
  await runUpdate(
    {
      roomId: room.roomId,
      oldCode: normalizedOldCode,
      creatorToken: room.creatorToken,
      name,
      description,
      code: normalizedCode,
      creatorUidOverride: room.creatorUid,
      skipCallerRoomSync: true,
    },
    {
      fetchImpl: deps?.fetchImpl,
      getIdToken: deps?.getIdToken,
    }
  );

  // SPEC-D1 S10: without injected batch seams the server owns the
  // fan-out (updateRoomSettingsBundle syncs every user_rooms row) and
  // settings changes are not audit-logged server-side, so the client
  // has no audit log id and no client-side sync count to report.
  if (!deps?.commitBatchOps) {
    return {
      status: 'completed',
      roomId: room.roomId,
      auditLogId: null,
      partialAuditLogId: null,
      syncedUserRoomCount: 0,
      failures: [],
    };
  }

  // Seam path (tests): the injected batcher writes the audit log in the
  // same batch as the first sync chunk.
  const allocateDocId = deps.allocateDocId ?? (() => `log_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`);
  const commitBatchOps = deps.commitBatchOps;
  const userRoomExists = deps.userRoomExists;
  if (!userRoomExists) {
    throw new Error('تعذر مزامنة إعدادات الغرفة: نواقص في أدوات المزامنة.');
  }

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
