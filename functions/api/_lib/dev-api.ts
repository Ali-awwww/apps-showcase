// SPEC-D1-1.0.0 §6.3 — developer admin endpoints (S9): dashboard,
// room messages, delete message/room, user status, room sync.
// Developer only, via verifyDeveloperUid (platformConfig/developer +
// users row, never a hard-coded uid).
import { docTsMs, decodePageCursor, encodePageCursor, isStoreError } from './chat-store.ts';
import { verifyDeveloperUid } from './dev-bot-tokens.ts';
import { clearRoomLatestIfDeleted, bumpMessagesVersionBestEffort, damascusDayString } from './room-messages.ts';
import { validMediaDurationSec } from './message-display.ts';
import {
  deleteFirebaseAuthUser,
  getServiceAccountAccessTokenDetailed,
  type JwtSigner,
} from './service-account.ts';
import {
  MAX_DAILY_MESSAGE_LIMIT,
  parseDailyMessageLimitConfig,
  resolveRoomDailyBudget,
  resolveChatStore,
  verifyFirebaseIdToken,
  type GuardDeps,
} from './notify-guard.ts';
import { resolveKv } from './kv-d1.ts';
import { sanitizeRoomMediaUrl } from './room-media.ts';

export interface DevApiResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface DevApiDeps extends GuardDeps {
  kv?: any;
  // Test seam for the service-account JWT signer (deleteDevUser's Auth
  // leg exchanges a JWT; tests inject a fake signer so no real key is
  // ever needed).
  signJwt?: JwtSigner;
}

function err(status: number, error: string, code?: string): DevApiResult {
  return {
    status,
    payload: { ok: false, error, ...(code ? { code } : {}) },
  };
}

function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

async function requireDeveloper(
  env: any,
  authHeader: string | null | undefined,
  deps: GuardDeps
): Promise<
  | { ok: true; store: any; uid: string }
  | { ok: false; result: DevApiResult; store?: any; uid?: string }
> {
  const store = await resolveChatStore(env, deps);
  if (!store) return { ok: false, result: err(503, 'الخدمة غير مهيأة حالياً.', 'internal') };
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) {
    return { ok: false, result: err(401, 'يلزم تسجيل الدخول أولاً.', 'unauthenticated') };
  }
  const token = header.slice(7).trim();
  if (!token || token.startsWith('chat_')) {
    return { ok: false, result: err(401, 'يلزم تسجيل الدخول أولاً.', 'unauthenticated') };
  }
  const uid = await verifyFirebaseIdToken(token, deps);
  if (!uid) return { ok: false, result: err(401, 'يلزم تسجيل الدخول أولاً.', 'unauthenticated') };
  const dev = await verifyDeveloperUid(store, uid);
  if (!dev.ok) {
    // SPEC-DELUSER-FIX2 §5 slice 3 — the store + uid ride along on
    // the 403 so the caller can write a best-effort audit entry for
    // the refused attempt. 401s carry neither: unauthenticated
    // probes are never logged.
    return {
      ok: false,
      result: err(403, 'هذه العملية للمطوّر فقط.', 'forbidden'),
      store,
      uid,
    };
  }
  return { ok: true, store, uid };
}

function publicMessage(
  env: any,
  doc: { id: string; data: Record<string, unknown> }
) {
  const d = doc.data;
  // SPEC-MEDIAURL-1.0.0 read guard (same as room-messages.ts): stored
  // media only surfaces when it points at the platform storage bucket.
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
    // SPEC-DELUSER-ROOMS §A1 — one batched pointer read for exactly
    // the users on this users page (follows the users-section cursor).
    // `rooms` is capped at 100/user; `roomsTotal` is the true count.
    const userRoomLinks = await store.listUserRoomsForUids(
      users.map((u: any) => u.id)
    );
    const roomsByUid = new Map<string, Array<{ roomId: string; roomName: string; role: string }>>();
    for (const link of userRoomLinks.links) {
      const list = roomsByUid.get(link.uid) ?? [];
      list.push({ roomId: link.roomId, roomName: link.roomName, role: link.role });
      roomsByUid.set(link.uid, list);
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
          rooms: (roomsByUid.get(u.id) ?? []).map((r) => ({
            roomId: r.roomId,
            roomName: r.roomName,
            role: r.role,
          })),
          roomsTotal: userRoomLinks.totals[u.id] ?? 0,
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


// --- GET/PATCH /api/dev/message-limit ---------------------------------------------------------------
// Global daily message limit + exempt accounts (Ali, 2026-12-12),
// developer only. Stored in platformConfig/chatapi beside the
// kill-switches; PATCH merges so the flags are never wiped.
async function messageLimitPayload(
  store: any,
  env?: any,
  deps: DevApiDeps = {}
): Promise<Record<string, unknown>> {
  const doc = await store.getPlatformConfig();
  const config = parseDailyMessageLimitConfig(doc?.data);
  const exempt = [];
  for (const uid of config.exemptUids) {
    const user = await store.getUser(uid).catch(() => null);
    exempt.push({
      uid,
      username: typeof user?.data?.username === 'string' ? user.data.username : '',
      displayName:
        typeof user?.data?.displayName === 'string' ? user.data.displayName : '',
    });
  }
  // Rooms are the main view (Ali): each room's own budget override
  // (null = global) + today's usage from the room counter.
  const kv = deps.kv ?? (env ? resolveKv(env) : null);
  const day = damascusDayString(deps.nowMs ?? Date.now());
  const rooms = [];
  for (const room of await store.listRoomsAdmin(300)) {
    let usedToday = 0;
    if (kv) {
      try {
        const raw = await kv.get(`writes:room:${room.id}:${day}`);
        usedToday = raw ? Number(raw) || 0 : 0;
      } catch { usedToday = 0; }
    }
    const override =
      typeof room.data.dailyBudget === 'number' &&
      Number.isInteger(room.data.dailyBudget) &&
      room.data.dailyBudget >= 1
        ? room.data.dailyBudget
        : null;
    rooms.push({
      roomId: room.id,
      name: typeof room.data.name === 'string' ? room.data.name : room.id,
      dailyBudget: override,
      effectiveBudget: resolveRoomDailyBudget(room.data, config.limit),
      usedToday,
    });
  }
  return { ok: true, limit: config.limit, exemptUids: config.exemptUids, exempt, rooms };
}

export async function getDevMessageLimit(
  env: any,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {}
): Promise<DevApiResult> {
  try {
    const dev = await requireDeveloper(env, authHeader, deps);
    if (!dev.ok) return dev.result;
    return { status: 200, payload: await messageLimitPayload(dev.store, env, deps) };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل حد الإرسال حالياً.');
    throw e;
  }
}

export async function updateDevMessageLimit(
  env: any,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {}
): Promise<DevApiResult> {
  try {
    const dev = await requireDeveloper(env, authHeader, deps);
    if (!dev.ok) return dev.result;
    const { store } = dev;
    if (
      body?.limit === undefined &&
      body?.exemptUids === undefined &&
      body?.roomBudgets === undefined
    ) {
      return err(400, 'لا يوجد ما يمكن تحديثه.');
    }
    const doc = await store.getPlatformConfig();
    const next: Record<string, unknown> = { ...(doc?.data ?? {}) };
    if (body?.limit !== undefined) {
      const limit = body.limit;
      if (
        typeof limit !== 'number' ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > MAX_DAILY_MESSAGE_LIMIT
      ) {
        return err(400, `الحد اليومي يجب أن يكون عدداً بين 1 و${MAX_DAILY_MESSAGE_LIMIT}.`);
      }
      next.roomDailyBudget = limit; delete next.dailyMessageLimit;
    }
    if (body?.exemptUids !== undefined) {
      if (
        !Array.isArray(body.exemptUids) ||
        body.exemptUids.length > 200 ||
        body.exemptUids.some(
          (x) => typeof x !== 'string' || x.length === 0 || x.length > 128
        )
      ) {
        return err(400, 'قائمة الحسابات المستثناة غير صالحة.');
      }
      next.dailyLimitExemptUids = [...new Set(body.exemptUids as string[])];
    }
    // Per-room overrides: [{roomId, budget}] — budget null clears
    // back to the global. Validate every room before applying any.
    let roomBudgetPatches: Array<{ roomId: string; budget: number | null }> = [];
    if (body?.roomBudgets !== undefined) {
      if (!Array.isArray(body.roomBudgets) || body.roomBudgets.length > 300) {
        return err(400, 'قائمة ميزانيات الغرف غير صالحة.');
      }
      const seen = new Set<string>();
      for (const item of body.roomBudgets as unknown[]) {
        const it = item as Record<string, unknown> | null;
        const roomId = it?.roomId;
        const budget = it?.budget;
        if (
          typeof roomId !== 'string' || !roomId || roomId.length > 128 ||
          seen.has(roomId) ||
          !(budget === null ||
            (typeof budget === 'number' && Number.isInteger(budget) &&
              budget >= 1 && budget <= MAX_DAILY_MESSAGE_LIMIT))
        ) {
          return err(400, 'قائمة ميزانيات الغرف غير صالحة.');
        }
        seen.add(roomId);
        roomBudgetPatches.push({ roomId, budget: budget as number | null });
      }
      for (const patch of roomBudgetPatches) {
        if (!(await store.getRoom(patch.roomId))) {
          return err(404, 'إحدى الغرف غير موجودة.');
        }
      }
    }
    await store.putPlatformConfig('chatapi', next, deps.nowMs ?? Date.now());
    for (const patch of roomBudgetPatches) {
      await store.patchRoom(patch.roomId, { dailyBudget: patch.budget });
    }
    return { status: 200, payload: await messageLimitPayload(store, env, deps) };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر حفظ حد الإرسال حالياً.');
    throw e;
  }
}

// --- GET /api/dev/reports ---------------------------------------------------------------------------
// Every room report across all rooms, developer only, newest first.
// Reports live per room (listReports), so this walks the admin room
// list (same 300-room cap as the dashboard) and aggregates; `total`
// is the true count for the tab badge, the returned page is capped
// by ?limit= (default 100, max 300). Rows carry the reporter NAME
// only — the reporter uid never leaves the server, same rule as the
// creator's per-room list. The reported message's sender + text ride
// along (best effort) so the developer can judge without opening
// the room; a deleted message simply omits them.
export async function getDevReports(
  env: any,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {},
  query?: Record<string, string | string[] | undefined>
): Promise<DevApiResult> {
  try {
    const dev = await requireDeveloper(env, authHeader, deps);
    if (!dev.ok) return dev.result;
    const { store } = dev;
    const limit = parsePageLimit(query, 'limit', 100, 300);
    const rooms = await store.listRoomsAdmin(300);
    const all: Array<{
      id: string;
      roomId: string;
      roomName: string;
      messageId: string;
      reporterName: string;
      reason: string;
      details?: string;
      createdAt: string | null;
      createdMs: number;
    }> = [];
    for (const room of rooms) {
      const reports = await store.listReports(room.id);
      for (const r of reports) {
        const d = r.data;
        all.push({
          id: r.id,
          roomId: room.id,
          roomName: typeof room.data.name === 'string' ? room.data.name : room.id,
          messageId: typeof d.messageId === 'string' ? d.messageId : '',
          reporterName: typeof d.reporterName === 'string' ? d.reporterName : '',
          reason: typeof d.reason === 'string' ? d.reason : '',
          ...(typeof d.details === 'string' && d.details
            ? { details: d.details }
            : {}),
          createdAt: iso(d.createdAt),
          createdMs: docTsMs(r, 'createdAt'),
        });
      }
    }
    all.sort((a, b) => b.createdMs - a.createdMs || (a.id < b.id ? 1 : -1));
    const page = all.slice(0, limit);
    const reports = [];
    for (const row of page) {
      const { createdMs: _createdMs, ...rest } = row;
      let message: { senderName: string; text: string } | undefined;
      if (row.messageId) {
        try {
          const doc = await store.getMessage(row.roomId, row.messageId);
          if (doc) {
            message = {
              senderName:
                typeof doc.data.senderName === 'string'
                  ? doc.data.senderName
                  : '',
              text: typeof doc.data.text === 'string' ? doc.data.text : '',
            };
          }
        } catch {
          // Best effort enrichment only.
        }
      }
      reports.push({ ...rest, ...(message ? { message } : {}) });
    }
    return {
      status: 200,
      payload: { ok: true, total: all.length, reports },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل البلاغات حالياً.');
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
      payload: { ok: true, roomId, messages: docs.map((doc: any) => publicMessage(env, doc)) },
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
    await clearRoomLatestIfDeleted(deps.kv ?? resolveKv(env), roomId, messageId);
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
    // A developer account can never be suspended through this
    // endpoint — not the caller's own (locking the only developer
    // out of every dev endpoint, verifyDeveloperUid refuses a
    // suspended developer) and not any other developer-flagged or
    // developer-config account (same belt-and-braces pair as
    // deleteDevUser). Reactivation stays allowed so a row suspended
    // by any other path can always be restored here.
    if (status === 'suspended') {
      if (targetUid === uid) {
        return err(403, 'لا يمكنك إيقاف حسابك الخاص.', 'forbidden');
      }
      const devConfig = await store.getDeveloperConfig();
      if (
        (devConfig && devConfig.data.uid === targetUid) ||
        target.data.isDeveloper === true
      ) {
        return err(403, 'لا يمكن إيقاف حساب المطوّر.', 'forbidden');
      }
    }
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

// --- DELETE /api/dev/users/:uid (SPEC-DELUSER-1.0.0 §3) ----------------------------------------
// Complete account delete: gates → D1 cascade (one batch) → Firebase
// Auth delete → audit. The order makes "Auth gone, D1 failed"
// impossible by construction, and every failure state explicit and
// retryable. See §3.3 for the pinned order and the partial-state rules.
function newLogId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `log_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
}

export async function writeUserDeleteAudit(
  store: any,
  entry: {
    action: string;
    developerUid: string;
    developerUsername: string;
    targetId: string;
    targetLabel: string;
    details: string;
    nowMs: number;
  }
): Promise<string> {
  const logId = newLogId();
  try {
    await store.createDeveloperLog(logId, {
      action: entry.action,
      developerUid: entry.developerUid,
      developerUsername: entry.developerUsername,
      targetType: 'user',
      targetId: entry.targetId,
      targetLabel: entry.targetLabel,
      details: entry.details,
      ts: new Date(entry.nowMs),
    });
  } catch {
    // Audit is best-effort (same rule as deleteDevRoom).
  }
  return logId;
}

export async function deleteDevUser(
  env: any,
  targetUidRaw: string,
  authHeader: string | null | undefined,
  deps: DevApiDeps = {}
): Promise<DevApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    // 1. Gates (no writes): developer check BEFORE target existence,
    // so a non-developer probing names always gets 403, never a
    // 400/404 that leaks existence.
    const dev = await requireDeveloper(env, authHeader, deps);
    const targetUid = (targetUidRaw ?? '').trim();
    if (!dev.ok) {
      // SPEC-DELUSER-FIX2 §5 slice 3 — a refused non-developer attempt
      // leaves a trace (best-effort, never breaks the 403). 401s carry
      // no store/uid and are never logged; no token material is ever
      // written to the log.
      if (dev.result.status === 403 && dev.store && dev.uid) {
        try {
          const caller = await dev.store.getUser(dev.uid);
          const callerUsername =
            caller && typeof caller.data.username === 'string'
              ? caller.data.username
              : '';
          await writeUserDeleteAudit(dev.store, {
            action: 'dev-user-delete-blocked',
            developerUid: dev.uid,
            developerUsername: callerUsername,
            targetId: targetUid,
            targetLabel: '',
            details: JSON.stringify({ code: 'forbidden' }),
            nowMs,
          });
        } catch {
          // Audit is best-effort.
        }
      }
      return dev.result;
    }
    const { store, uid } = dev;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(targetUid)) {
      return err(400, 'معرّف الحساب غير صالح.', 'invalid');
    }
    if (targetUid === uid) {
      return err(403, 'لا يمكن حذف حسابك الخاص.', 'forbidden');
    }
    // Belt and braces: the developer-config uid is never deletable by
    // this endpoint even if its user row somehow lost the flag.
    const devConfig = await store.getDeveloperConfig();
    if (devConfig && devConfig.data.uid === targetUid) {
      return err(403, 'لا يمكن حذف حساب المطوّر.', 'forbidden');
    }
    const target = await store.getUser(targetUid);
    const devUser = await store.getUser(uid);
    const devUsername =
      devUser && typeof devUser.data.username === 'string'
        ? devUser.data.username
        : '';
    if (!target) {
      // No D1 row. Either a first attempt on an unknown uid (404, Auth
      // never called) or a RETRY after a partial delete (§3.3b): the
      // partial audit entry is the marker that tells them apart — the
      // endpoint is otherwise stateless. A retry for a uid that never
      // existed anywhere has no marker, so it 404s like a first
      // attempt (there is no partial state to clear for it).
      const logs = await store.listDeveloperLogs(200);
      const marker = logs.find(
        (l: any) =>
          l.data.action === 'dev-user-delete-partial' &&
          l.data.targetId === targetUid
      );
      if (!marker) return err(404, 'الحساب غير موجود.', 'not-found');
      const username =
        typeof marker.data.targetLabel === 'string'
          ? marker.data.targetLabel
          : '';
      // SPEC-DELUSER-FIX2 §5 slice 3 — the service-account
      // precondition fails closed WITH a reason code AND a blocked
      // audit entry. A 503 must never again leave zero trace.
      const sa = await getServiceAccountAccessTokenDetailed(env, deps);
      if (!sa.token) {
        const code = sa.reason ?? 'sa_exchange';
        await writeUserDeleteAudit(store, {
          action: 'dev-user-delete-blocked',
          developerUid: uid,
          developerUsername: devUsername,
          targetId: targetUid,
          targetLabel: username,
          details: JSON.stringify({ code }),
          nowMs,
        });
        return {
          status: 503,
          payload: {
            ok: false,
            error: 'خدمة حذف حسابات الدخول غير مهيأة حالياً.',
            code,
          },
        };
      }
      const accessToken = sa.token;
      const auth = await deleteFirebaseAuthUser(env, targetUid, {
        ...deps,
        accessToken,
      });
      if (auth === 'unavailable') {
        const logId = await writeUserDeleteAudit(store, {
          action: 'dev-user-delete-partial',
          developerUid: uid,
          developerUsername: devUsername,
          targetId: targetUid,
          targetLabel: username,
          details: JSON.stringify({ authDeleted: false, counts: null }),
          nowMs,
        });
        return {
          status: 502,
          payload: {
            ok: false,
            error:
              'تم حذف بيانات الحساب من قاعدة البيانات، لكن تعذّر حذف حساب الدخول (Firebase Auth). أعد المحاولة لحذف حساب الدخول.',
            partial: {
              d1Deleted: true,
              authDeleted: false,
              counts: null,
              uid: targetUid,
              username,
            },
            logId,
          },
        };
      }
      // 'deleted' or 'not-found' (Auth user already gone): the D1 part
      // was done by the earlier attempt, the Auth part is done now.
      const logId = await writeUserDeleteAudit(store, {
        action: 'dev-user-deleted',
        developerUid: uid,
        developerUsername: devUsername,
        targetId: targetUid,
        targetLabel: username,
        details: JSON.stringify({ authDeleted: true, counts: null }),
        nowMs,
      });
      return {
        status: 200,
        payload: {
          ok: true,
          deleted: true,
          uid: targetUid,
          username,
          counts: {
            users: 0,
            usernames: 0,
            userRooms: 0,
            roomMembers: 0,
            presence: 0,
            iconClaims: 0,
            joinRequests: 0,
            botTokens: 0,
            userBotTokens: 0,
            webhooks: 0,
            webhookSecrets: 0,
            roomMessages: 0,
            decisions: 0,
            memberHistory: 0,
            reports: 0,
            inboxRecords: 0,
            inboxEvents: 0,
            inboxCursors: 0,
          },
          authDeleted: true,
          d1Deleted: false,
          alreadyDeleted: true,
          logId,
        },
      };
    }
    if (target.data.isDeveloper === true) {
      return err(403, 'لا يمكن حذف حساب المطوّر.', 'forbidden');
    }
    // Creator-block: refuse loudly, never orphan rooms.
    const createdRooms = await store.listRoomsByCreatorUid(targetUid);
    if (createdRooms.length > 0) {
      const shown = createdRooms.slice(0, 5);
      const names = shown
        .map((r: any) =>
          typeof r.data.name === 'string' && r.data.name ? r.data.name : r.id
        )
        .map((n: string) => `«${n}»`)
        .join('، ');
      const overflow =
        createdRooms.length > 5
          ? ` و${createdRooms.length - 5} غرف أخرى`
          : '';
      return {
        status: 409,
        payload: {
          ok: false,
          code: 'creator-block',
          error: `لا يمكن حذف هذا الحساب لأنه منشئ الغرف التالية: ${names}${overflow}. احذف هذه الغرف أولاً ثم أعد المحاولة.`,
          rooms: shown.map((r: any) => ({
            id: r.id,
            name:
              typeof r.data.name === 'string' && r.data.name
                ? r.data.name
                : r.id,
          })),
        },
      };
    }
    const username =
      typeof target.data.username === 'string' ? target.data.username : targetUid;
    // Service-account precondition BEFORE any D1 write: deleting the
    // rows while knowing Auth cannot be deleted would manufacture the
    // partial state on purpose. Fail closed, delete nothing.
    // SPEC-DELUSER-FIX2 §5 slice 3 — with a reason code AND a blocked
    // audit entry, so a 503 never again leaves zero trace.
    const sa = await getServiceAccountAccessTokenDetailed(env, deps);
    if (!sa.token) {
      const code = sa.reason ?? 'sa_exchange';
      await writeUserDeleteAudit(store, {
        action: 'dev-user-delete-blocked',
        developerUid: uid,
        developerUsername: devUsername,
        targetId: targetUid,
        targetLabel: username,
        details: JSON.stringify({ code }),
        nowMs,
      });
      return {
        status: 503,
        payload: {
          ok: false,
          error: 'خدمة حذف حسابات الدخول غير مهيأة حالياً.',
          code,
        },
      };
    }
    const accessToken = sa.token;
    // 2. D1 cascade (one batch — atomicity is the rollback).
    // Collect the target's (room, message) pairs FIRST: the cascade
    // deletes the rows, and the per-room maintenance below needs them
    // (SPEC-DELUSER-ROOMS §B2).
    const userMessages: Array<{ roomId: string; messageId: string }> =
      await store.listUserMessageRefs(targetUid);
    const counts = await store.deleteUserCascade(targetUid);
    // 2b. Per-room maintenance for every room the target posted in —
    // the same maintenance the message-delete path uses
    // (clearRoomLatestIfDeleted, bumpMessagesVersionBestEffort):
    // a room whose latest message was the target's must not keep a
    // ghost "latest message" or a stale version. Best effort on
    // purpose: the cascade already succeeded.
    for (const m of userMessages) {
      await clearRoomLatestIfDeleted(
        deps.kv ?? resolveKv(env),
        m.roomId,
        m.messageId
      );
    }
    for (const roomId of [...new Set(userMessages.map((m) => m.roomId))]) {
      await bumpMessagesVersionBestEffort(store, roomId);
    }
    // 3. Firebase Auth delete (USER_NOT_FOUND is idempotent success).
    const auth = await deleteFirebaseAuthUser(env, targetUid, {
      ...deps,
      accessToken,
    });
    if (auth === 'unavailable') {
      // 4b. Partial: D1 is gone, Auth failed. Do NOT roll back (there
      // is nothing to roll back to); the retry rule (§3.3b) recovers it.
      const logId = await writeUserDeleteAudit(store, {
        action: 'dev-user-delete-partial',
        developerUid: uid,
        developerUsername: devUsername,
        targetId: targetUid,
        targetLabel: username,
        details: JSON.stringify({ authDeleted: false, counts }),
        nowMs,
      });
      return {
        status: 502,
        payload: {
          ok: false,
          error:
            'تم حذف بيانات الحساب من قاعدة البيانات، لكن تعذّر حذف حساب الدخول (Firebase Auth). أعد المحاولة لحذف حساب الدخول.',
          partial: {
            d1Deleted: true,
            authDeleted: false,
            counts,
            uid: targetUid,
            username,
          },
          logId,
        },
      };
    }
    // 4. Audit (best-effort, never breaks the operation).
    const logId = await writeUserDeleteAudit(store, {
      action: 'dev-user-deleted',
      developerUid: uid,
      developerUsername: devUsername,
      targetId: targetUid,
      targetLabel: username,
      details: JSON.stringify({ authDeleted: true, counts }),
      nowMs,
    });
    return {
      status: 200,
      payload: {
        ok: true,
        deleted: true,
        uid: targetUid,
        username,
        counts,
        authDeleted: true,
        logId,
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر حذف الحساب حالياً.', 'internal');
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
