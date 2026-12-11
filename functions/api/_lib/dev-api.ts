// SPEC-D1-1.0.0 §6.3 — developer admin endpoints (S9): dashboard,
// room messages, delete message/room, user status, room sync.
// Developer only, via verifyDeveloperUid (platformConfig/developer +
// users row, never a hard-coded uid).
import { docTsMs, decodePageCursor, encodePageCursor, isStoreError } from './chat-store.ts';
import { verifyDeveloperUid } from './dev-bot-tokens.ts';
import { clearRoomLatestIfDeleted, bumpMessagesVersionBestEffort } from './room-messages.ts';
import {
  resolveChatStore,
  verifyFirebaseIdToken,
  type GuardDeps,
} from './notify-guard.ts';

export interface DevApiResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface DevApiDeps extends GuardDeps {
  kv?: any;
}

function err(status: number, error: string): DevApiResult {
  return { status, payload: { ok: false, error } };
}

function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

async function requireDeveloper(
  env: any,
  authHeader: string | null | undefined,
  deps: GuardDeps
): Promise<{ ok: true; store: any; uid: string } | { ok: false; result: DevApiResult }> {
  const store = await resolveChatStore(env, deps);
  if (!store) return { ok: false, result: err(503, 'الخدمة غير مهيأة حالياً.') };
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) {
    return { ok: false, result: err(401, 'يلزم تسجيل الدخول أولاً.') };
  }
  const token = header.slice(7).trim();
  if (!token || token.startsWith('chat_')) {
    return { ok: false, result: err(401, 'يلزم تسجيل الدخول أولاً.') };
  }
  const uid = await verifyFirebaseIdToken(token, deps);
  if (!uid) return { ok: false, result: err(401, 'يلزم تسجيل الدخول أولاً.') };
  const dev = await verifyDeveloperUid(store, uid);
  if (!dev.ok) {
    return { ok: false, result: err(403, 'هذه العملية للمطوّر فقط.') };
  }
  return { ok: true, store, uid };
}

function publicMessage(doc: { id: string; data: Record<string, unknown> }) {
  const d = doc.data;
  const mentions = Array.isArray(d.mentions)
    ? (d.mentions as unknown[]).filter((m): m is string => typeof m === 'string')
    : [];
  return {
    id: doc.id,
    senderName: typeof d.senderName === 'string' ? d.senderName : '',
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
    ...(typeof d.mediaType === 'string' && typeof d.mediaUrl === 'string'
      ? {
          media: {
            mediaType: d.mediaType,
            mediaUrl: d.mediaUrl,
            ...(typeof d.mediaThumbUrl === 'string'
              ? { mediaThumbUrl: d.mediaThumbUrl }
              : {}),
          },
        }
      : {}),
    ...(d.viaApi === true ? { viaApi: true as const } : {}),
  };
}

// --- GET /api/dev/dashboard ----------------------------------------------------------------
// S3 (spec §6.3): limit/cursor pagination per section. Query keys:
// users_limit / users_cursor, rooms_limit / rooms_cursor,
// logs_limit / logs_cursor. Defaults 100/100/100, maxima 300/300/200
// (the old fixed caps). The response adds a `pagination` block;
// users/rooms/logs keep their previous shapes.
const DASHBOARD_DEFAULTS = { users: 100, rooms: 100, logs: 100 };
const DASHBOARD_MAXIMA = { users: 300, rooms: 300, logs: 200 };

function queryValue(
  query: Record<string, string | string[] | undefined> | undefined,
  key: string
): string | undefined {
  const v = query?.[key];
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && typeof v[0] === 'string') return v[0];
  return undefined;
}

function parsePageLimit(
  query: Record<string, string | string[] | undefined> | undefined,
  key: string,
  fallback: number,
  max: number
): number {
  const raw = queryValue(query, key);
  if (raw === undefined) return fallback;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}

export async function getDevDashboard(
  env: any,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {},
  query?: Record<string, string | string[] | undefined>
): Promise<DevApiResult> {
  try {
    const dev = await requireDeveloper(env, authHeader, deps);
    if (!dev.ok) return dev.result;
    const { store } = dev;
    const limits = {
      users: parsePageLimit(query, 'users_limit', DASHBOARD_DEFAULTS.users, DASHBOARD_MAXIMA.users),
      rooms: parsePageLimit(query, 'rooms_limit', DASHBOARD_DEFAULTS.rooms, DASHBOARD_MAXIMA.rooms),
      logs: parsePageLimit(query, 'logs_limit', DASHBOARD_DEFAULTS.logs, DASHBOARD_MAXIMA.logs),
    };
    const cursors = {
      users: queryValue(query, 'users_cursor'),
      rooms: queryValue(query, 'rooms_cursor'),
      logs: queryValue(query, 'logs_cursor'),
    };
    // An explicitly-provided cursor that does not decode is a bad
    // request, not an empty first page.
    for (const key of ['users', 'rooms', 'logs'] as const) {
      const c = cursors[key];
      if (c !== undefined && c !== '' && decodePageCursor(c) === null) {
        return err(400, 'مؤشر الصفحة غير صالح.');
      }
    }
    // Fetch one extra row per section to learn hasMore without a
    // second query; the extra row is dropped before responding.
    const usersAll = await store.listUsers(limits.users + 1, cursors.users);
    const roomsAll = await store.listRoomsAdmin(limits.rooms + 1, cursors.rooms);
    const logsAll = await store.listDeveloperLogs(limits.logs + 1, cursors.logs);
    const pageOf = (
      rows: any[],
      limit: number,
      tsField: string
    ): { rows: any[]; pagination: { hasMore: boolean; nextCursor: string | null } } => {
      const hasMore = rows.length > limit;
      const kept = hasMore ? rows.slice(0, limit) : rows;
      const last = kept[kept.length - 1];
      return {
        rows: kept,
        pagination: {
          hasMore,
          nextCursor:
            hasMore && last
              ? encodePageCursor(docTsMs(last, tsField), last.id)
              : null,
        },
      };
    };
    const usersPage = pageOf(usersAll, limits.users, 'createdAt');
    const roomsPage = pageOf(roomsAll, limits.rooms, 'createdAt');
    const logsPage = pageOf(logsAll, limits.logs, 'ts');
    const users = usersPage.rows;
    const rooms = roomsPage.rows;
    const logs = logsPage.rows;
    const memberCounts: Record<string, number> = {};
    for (const room of rooms) {
      memberCounts[room.id] = await store.countRoomMembers(room.id);
    }
    return {
      status: 200,
      payload: {
        ok: true,
        users: users.map((u: any) => ({
          uid: u.id,
          username: typeof u.data.username === 'string' ? u.data.username : '',
          status: typeof u.data.status === 'string' ? u.data.status : 'active',
          isDeveloper: u.data.isDeveloper === true,
          createdAt: iso(u.data.createdAt),
        })),
        rooms: rooms.map((r: any) => ({
          id: r.id,
          name: typeof r.data.name === 'string' ? r.data.name : '',
          ...(typeof r.data.description === 'string' && r.data.description
            ? { description: r.data.description }
            : {}),
          code: typeof r.data.code === 'string' ? r.data.code : '',
          creatorUid: typeof r.data.creatorUid === 'string' ? r.data.creatorUid : null,
          createdAt: iso(r.data.createdAt),
        })),
        logs: logs.map((l: any) => ({
          id: l.id,
          developerUid: l.data.developerUid,
          developerUsername: l.data.developerUsername,
          action: l.data.action,
          targetType: l.data.targetType,
          targetId: l.data.targetId,
          targetLabel: l.data.targetLabel,
          ts: iso(l.data.ts),
        })),
        memberCounts,
        pagination: {
          users: usersPage.pagination,
          rooms: roomsPage.pagination,
          logs: logsPage.pagination,
        },
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل لوحة المطوّر حالياً.');
    throw e;
  }
}

// --- GET /api/dev/rooms/{id}/messages ----------------------------------------------------------
export async function getDevRoomMessages(
  env: any,
  roomIdRaw: string,
  limitRaw: unknown,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {}
): Promise<DevApiResult> {
  try {
    const dev = await requireDeveloper(env, authHeader, deps);
    if (!dev.ok) return dev.result;
    const { store } = dev;
    const roomId = (roomIdRaw ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(roomId)) {
      return err(400, 'معرّف الغرفة غير صالح.');
    }
    const limit = Number.isFinite(Number(limitRaw))
      ? Math.min(1000, Math.max(1, Math.floor(Number(limitRaw))))
      : 100;
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    const docs = await store.listRoomMessages(roomId, limit);
    return {
      status: 200,
      payload: { ok: true, roomId, messages: docs.map(publicMessage) },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل رسائل الغرفة حالياً.');
    throw e;
  }
}

// --- POST /api/dev/messages/delete -----------------------------------------------------------------
export async function deleteDevMessage(
  env: any,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {}
): Promise<DevApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const dev = await requireDeveloper(env, authHeader, deps);
    if (!dev.ok) return dev.result;
    const { store, uid } = dev;
    const roomId = typeof body?.roomId === 'string' ? body.roomId.trim() : '';
    const messageId =
      typeof body?.messageId === 'string' ? body.messageId.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(roomId) || !/^[A-Za-z0-9_-]{1,128}$/.test(messageId)) {
      return err(400, 'معرّف الغرفة أو الرسالة غير صالح.');
    }
    const message = await store.getMessage(roomId, messageId);
    if (!message) return err(404, 'الرسالة غير موجودة.');
    const ok = await store.deleteMessage(roomId, messageId);
    if (!ok) return err(503, 'تعذر حذف الرسالة حالياً.');
    // B1-R: the developer delete path also maintains the `room-latest`
    // pointer (same gap as handleDeleteMessage).
    await clearRoomLatestIfDeleted(deps.kv ?? env?.VISITS_KV, roomId, messageId);
    // F-QA2-1: bump the messages version (same gap as handleDeleteMessage).
    await bumpMessagesVersionBestEffort(store, roomId);
    const devUser = await store.getUser(uid);
    const logId =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `log_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
    try {
      await store.createDeveloperLog(logId, {
        action: 'dev-message-deleted',
        developerUid: uid,
        developerUsername:
          devUser && typeof devUser.data.username === 'string'
            ? devUser.data.username
            : '',
        targetType: 'message',
        targetId: messageId,
        targetLabel:
          typeof message.data.senderName === 'string' ? message.data.senderName : messageId,
        ts: new Date(nowMs),
      });
    } catch {
      // Audit is best-effort.
    }
    return { status: 200, payload: { ok: true, deleted: true, logId } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر حذف الرسالة حالياً.');
    throw e;
  }
}

// --- POST /api/dev/rooms/delete ----------------------------------------------------------------------
export async function deleteDevRoom(
  env: any,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {}
): Promise<DevApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const dev = await requireDeveloper(env, authHeader, deps);
    if (!dev.ok) return dev.result;
    const { store, uid } = dev;
    const roomId = typeof body?.roomId === 'string' ? body.roomId.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(roomId)) {
      return err(400, 'معرّف الغرفة غير صالح.');
    }
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    const counts = await store.deleteRoomCascade(roomId);
    const devUser = await store.getUser(uid);
    const logId =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `log_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
    try {
      await store.createDeveloperLog(logId, {
        action: 'dev-room-deleted',
        developerUid: uid,
        developerUsername:
          devUser && typeof devUser.data.username === 'string'
            ? devUser.data.username
            : '',
        targetType: 'room',
        targetId: roomId,
        targetLabel:
          typeof room.data.name === 'string' ? room.data.name : roomId,
        ts: new Date(nowMs),
      });
    } catch {
      // Audit is best-effort.
    }
    return { status: 200, payload: { ok: true, deleted: true, counts, logId } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر حذف الغرفة حالياً.');
    throw e;
  }
}

// --- POST /api/dev/users/status --------------------------------------------------------------------------
export async function setDevUserStatus(
  env: any,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {}
): Promise<DevApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const dev = await requireDeveloper(env, authHeader, deps);
    if (!dev.ok) return dev.result;
    const { store, uid } = dev;
    const targetUid = typeof body?.uid === 'string' ? body.uid.trim() : '';
    const status = typeof body?.status === 'string' ? body.status.trim() : '';
    if (!targetUid) return err(400, 'معرّف الحساب غير صالح.');
    if (status !== 'active' && status !== 'suspended') {
      return err(400, 'الحالة غير صالحة.');
    }
    const target = await store.getUser(targetUid);
    if (!target) return err(404, 'الحساب غير موجود.');
    const ok = await store.patchUser(targetUid, {
      status,
      updatedAt: new Date(nowMs),
    });
    if (!ok) return err(503, 'تعذر تحديث حالة الحساب حالياً.');
    const devUser = await store.getUser(uid);
    const logId =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `log_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
    try {
      await store.createDeveloperLog(logId, {
        // The status rides in the action so the dev panel can tell a
        // suspension from a reactivation in the history (no details
        // column exists on developer_logs).
        action: `dev-user-${status}`,
        developerUid: uid,
        developerUsername:
          devUser && typeof devUser.data.username === 'string'
            ? devUser.data.username
            : '',
        targetType: 'user',
        targetId: targetUid,
        targetLabel:
          typeof target.data.username === 'string' ? target.data.username : targetUid,
        ts: new Date(nowMs),
      });
    } catch {
      // Audit is best-effort.
    }
    return { status: 200, payload: { ok: true, uid: targetUid, status } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحديث حالة الحساب حالياً.');
    throw e;
  }
}

// --- POST /api/dev/rooms/{id}/sync ---------------------------------------------------------------------------
export async function syncDevRoom(
  env: any,
  roomIdRaw: string,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {}
): Promise<DevApiResult> {
  try {
    const dev = await requireDeveloper(env, authHeader, deps);
    if (!dev.ok) return dev.result;
    const { store } = dev;
    const roomId = (roomIdRaw ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(roomId)) {
      return err(400, 'معرّف الغرفة غير صالح.');
    }
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    const roomName = typeof room.data.name === 'string' ? room.data.name : '';
    // Repair: every user_rooms pointer for this room carries the
    // current room name (renames fan out here, idempotently).
    const entries = await store.listRoomUserEntries(roomId);
    let fixedUserRooms = 0;
    for (const entry of entries) {
      if (entry.data.roomName !== roomName) {
        const entryUid =
          typeof entry.data.uid === 'string' ? entry.data.uid : null;
        if (!entryUid) continue;
        await store.putUserRoomEntry(entryUid, roomId, {
          ...entry.data,
          roomName,
        });
        fixedUserRooms++;
      }
    }
    const members = await store.countRoomMembers(roomId);
    const membersVersion =
      typeof room.data.membersVersion === 'number' ? room.data.membersVersion : 0;
    return {
      status: 200,
      payload: {
        ok: true,
        roomId,
        fixedUserRooms,
        members,
        membersVersion,
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر مزامنة الغرفة حالياً.');
    throw e;
  }
}
