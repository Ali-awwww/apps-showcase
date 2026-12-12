// SPEC-D1-1.0.0 §5/§6 — the D1 ChatStore: SQL over a D1DatabaseLike
// binding (production env.CHAT_DB; local/tests the bun:sqlite shim).
// Every query path is served by an index (§5 — D1 counts rows
// scanned). Timestamps INTEGER ms (D2), JSON TEXT (D3), booleans
// INTEGER 0/1. No foreign keys (D4). Multi-row writes are one
// db.batch() (D10). Rows map to Firestore-shaped docs at the boundary
// so handlers see the same shapes as the reference store.
import {
  bool01,
  dateToMs,
  jsonParseArray,
  jsonStringify,
  msToDate,
  putIfPresent,
  type D1DatabaseLike,
  type D1Value,
} from './d1.ts';
import type { FirestoreDoc } from './firestore-rest.ts';
import type { ChatStore, DeleteRoomCounts, DeleteUserCounts, MessagesPage, PushSubscriptionRecord, UserRoomLinkRow, UserRoomLinks } from './chat-store.ts';
import { MAX_USER_ROOM_LINKS, decodePageCursor } from './chat-store.ts';
import { MAX_PUSH_SUBSCRIPTIONS_PER_USER } from './push-endpoint.ts';

function toMs(v: unknown): number | null {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number' && Number.isFinite(v)) return Math.floor(v);
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

// Local SHA-256 hex (same bytes as notify-guard's sha256Hex). It lives
// here instead of being imported: notify-guard imports this store
// (D1ChatStore), so importing sha256Hex back would be a cycle.
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function int(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : null;
}

async function insertOrReplace(
  db: D1DatabaseLike,
  table: string,
  cols: Array<[string, D1Value]>
): Promise<void> {
  const names = cols.map(([c]) => c).join(', ');
  const marks = cols.map(() => '?').join(', ');
  await db
    .prepare(`INSERT OR REPLACE INTO ${table} (${names}) VALUES (${marks})`)
    .bind(...cols.map(([, v]) => v))
    .run();
}

async function updateRow(
  db: D1DatabaseLike,
  table: string,
  set: Array<[string, D1Value]>,
  whereSql: string,
  whereParams: D1Value[]
): Promise<boolean> {
  if (set.length === 0) return true;
  const clause = set.map(([c]) => `${c} = ?`).join(', ');
  const res = await db
    .prepare(`UPDATE ${table} SET ${clause} WHERE ${whereSql}`)
    .bind(...set.map(([, v]) => v), ...whereParams)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// --- Row -> Firestore-shaped doc -------------------------------------------

function userDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    username: r.username,
    usernameLower: r.username_lower,
    displayName: r.display_name,
    createdAt: msToDate(r.created_at as number),
    updatedAt: msToDate(r.updated_at as number),
  };
  if (r.is_developer === 1) data.isDeveloper = true;
  putIfPresent(data, 'status', r.status);
  putIfPresent(data, 'avatarType', r.avatar_type);
  putIfPresent(data, 'avatarIcon', r.avatar_icon);
  putIfPresent(data, 'avatarUrl', r.avatar_url);
  if (r.room_profile_completed !== null && r.room_profile_completed !== undefined) {
    data.roomProfileCompleted = r.room_profile_completed === 1;
  }
  putIfPresent(data, 'activeSessionId', r.active_session_id);
  return { id: r.uid as string, data };
}

function roomDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    name: r.name,
    code: r.code,
    creatorToken: r.creator_token,
    createdAt: msToDate(r.created_at as number),
  };
  putIfPresent(data, 'description', r.description);
  putIfPresent(data, 'creatorUid', r.creator_uid);
  if (typeof r.ranks === 'string' && r.ranks) {
    try {
      data.ranks = JSON.parse(r.ranks);
    } catch {
      // keep absent on corrupt JSON
    }
  }
  putIfPresent(data, 'proofId', r.proof_id);
  putIfPresent(data, 'updatedAt', msToDate(r.updated_at as number | null));
  data.membersVersion = typeof r.members_version === 'number' ? r.members_version : 0;
  // F-QA2-1: 0002 column; absent on a pre-migration DB → 0.
  data.messagesVersion = typeof r.messages_version === 'number' ? r.messages_version : 0;
  // Chat modes (0012): absent on a pre-migration DB -> normal, no speakers.
  data.chatMode = r.chat_mode === 'vip' ? 'vip' : 'normal';
  // Room tasks (0015): designated task source uid, null = feature off
  // (also null on a pre-migration DB where the column is absent).
  data.taskSourceUid = typeof r.task_source_uid === 'string' && r.task_source_uid ? r.task_source_uid : null;
  data.dailyBudget = typeof r.daily_budget === 'number' && Number.isInteger(r.daily_budget) ? r.daily_budget : null;
  data.memberMessageLimits = {};
  if (typeof r.member_message_limits === 'string' && r.member_message_limits) {
    try { const p = JSON.parse(r.member_message_limits); if (p && typeof p === 'object' && !Array.isArray(p)) data.memberMessageLimits = p; } catch {}
  }
  data.memberLimitExemptUids = [];
  if (typeof r.member_limit_exempt_uids === 'string' && r.member_limit_exempt_uids) {
    try { const p = JSON.parse(r.member_limit_exempt_uids); if (Array.isArray(p)) data.memberLimitExemptUids = p.filter((x) => typeof x === 'string'); } catch {}
  }
  // VIP auto-expiry (0014): epoch ms, absent pre-migration -> null.
  data.vipUntil = typeof r.vip_until === 'number' ? r.vip_until : null;
  data.vipSpeakers = [];
  if (typeof r.vip_speakers === 'string' && r.vip_speakers) {
    try {
      const parsed = JSON.parse(r.vip_speakers);
      if (Array.isArray(parsed)) data.vipSpeakers = parsed.filter((x) => typeof x === 'string');
    } catch { /* keep [] on corrupt JSON */ }
  }
  return { id: r.room_id as string, data };
}

function memberDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    name: r.name,
    status: r.status,
    roomCode: r.room_code,
    proofId: r.proof_id,
    createdAt: msToDate(r.created_at as number),
    updatedAt: msToDate(r.updated_at as number),
  };
  putIfPresent(data, 'rank', r.rank);
  if (r.pre_allowed !== null && r.pre_allowed !== undefined) {
    data.preAllowed = r.pre_allowed === 1;
  }
  if (r.is_creator === 1) data.isCreator = true;
  putIfPresent(data, 'userId', r.user_id);
  putIfPresent(data, 'avatarType', r.avatar_type);
  putIfPresent(data, 'avatarIcon', r.avatar_icon);
  putIfPresent(data, 'avatarUrl', r.avatar_url);
  // 0009: member_type only when declared ('human' | 'ai'); NULL/absent
  // (pre-migration DB or not yet declared) leaves the field off.
  if (r.member_type === 'human' || r.member_type === 'ai') {
    data.memberType = r.member_type;
  }
  return { id: r.member_id as string, data };
}

function reportDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    messageId: r.message_id,
    reporterUid: r.reporter_uid,
    reporterName: r.reporter_name,
    reason: r.reason,
    createdAt: msToDate(r.created_at as number),
  };
  putIfPresent(data, 'details', r.details);
  return { id: r.report_id as string, data };
}

function taskDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    messageId: r.message_id,
    sourceUid: r.source_uid,
    sourceName: r.source_name,
    assigneeUid: r.assignee_uid,
    assigneeName: r.assignee_name,
    text: r.text,
    status:
      r.status === 'done'
        ? 'done'
        : r.status === 'pending_review'
          ? 'pending_review'
          : 'pending',
    createdAt: msToDate(r.created_at as number),
    doneAt: msToDate(r.done_at as number | null),
    reviewRequestedAt: msToDate(r.review_requested_at as number | null),
    reviewedAt: msToDate(r.reviewed_at as number | null),
    updatedAt: msToDate(r.updated_at as number),
  };
  return { id: r.task_id as string, data };
}

function messageDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    senderName: r.sender_name,
    memberId: r.member_id,
    ts: msToDate(r.ts as number),
    roomCode: r.room_code,
  };
  putIfPresent(data, 'senderRank', r.sender_rank);
  putIfPresent(data, 'senderUid', r.sender_uid);
  putIfPresent(data, 'senderAvatarType', r.sender_avatar_type);
  putIfPresent(data, 'senderAvatarIcon', r.sender_avatar_icon);
  putIfPresent(data, 'senderAvatarUrl', r.sender_avatar_url);
  putIfPresent(data, 'text', r.text);
  putIfPresent(data, 'mediaType', r.media_type);
  putIfPresent(data, 'mediaUrl', r.media_url);
  putIfPresent(data, 'mediaThumbUrl', r.media_thumb_url);
  // 0009: voice duration (seconds) reads back when stored.
  if (typeof r.media_duration_sec === 'number' && r.media_duration_sec > 0) {
    data.mediaDurationSec = r.media_duration_sec;
  }
  putIfPresent(data, 'replyToMessageId', r.reply_to_message_id);
  if (r.edited === 1) data.edited = true;
  const mentions = jsonParseArray(r.mentions);
  if (typeof r.mentions === 'string' && r.mentions) data.mentions = mentions;
  if (r.via_api === 1) data.viaApi = true;
  return { id: r.message_id as string, data };
}

function userRoomDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    uid: r.uid,
    roomId: r.room_id,
    roomName: r.room_name,
    role: r.role,
    roomCode: r.room_code,
    memberName: r.member_name,
    updatedAt: msToDate(r.updated_at as number),
  };
  putIfPresent(data, 'creatorToken', r.creator_token);
  putIfPresent(data, 'memberId', r.member_id);
  putIfPresent(data, 'requestId', r.request_id);
  putIfPresent(data, 'rank', r.rank);
  putIfPresent(data, 'lastReadAt', msToDate(r.last_read_at as number | null));
  return { id: r.room_id as string, data };
}

function botTokenDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    uid: r.uid,
    tokenId: r.token_id,
    rooms: jsonParseArray(r.rooms),
    createdAt: msToDate(r.created_at as number),
    lastUsedAt: msToDate(r.last_used_at as number | null),
  };
  if (r.revoked === 1) data.revoked = true;
  putIfPresent(data, 'createdBy', r.created_by);
  putIfPresent(data, 'createdVia', r.created_via);
  return { id: r.token_hash as string, data };
}

function userBotTokenDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    name: r.name,
    rooms: jsonParseArray(r.rooms),
    tokenHash: r.token_hash,
    createdAt: msToDate(r.created_at as number),
    lastUsedAt: msToDate(r.last_used_at as number | null),
  };
  if (r.revoked === 1) data.revoked = true;
  putIfPresent(data, 'createdBy', r.created_by);
  putIfPresent(data, 'createdVia', r.created_via);
  return { id: r.token_id as string, data };
}

function webhookDoc(r: Record<string, unknown>): FirestoreDoc {
  const data: Record<string, unknown> = {
    url: r.url,
    rooms: jsonParseArray(r.rooms),
    name: r.name,
    status: r.status,
    consecutiveFailures:
      typeof r.consecutive_failures === 'number' ? r.consecutive_failures : 0,
    createdAt: msToDate(r.created_at as number),
  };
  if (r.enabled === 1) data.enabled = true;
  else if (r.enabled === 0) data.enabled = false;
  putIfPresent(data, 'lastDeliveredAt', msToDate(r.last_delivered_at as number | null));
  return { id: r.webhook_id as string, data };
}

// 0009 — member insert with member_type included ONLY when a type is
// declared. Pre-migration databases (and old-schema tests) have no
// member_type column; an unconditional column would break every join
// there, while a declaring join correctly requires migration 0009.
function memberInsertStmt(
  db: D1DatabaseLike,
  roomId: string,
  memberId: string,
  data: Record<string, unknown>
) {
  const baseCols =
    'member_id, room_id, name, rank, status, room_code, pre_allowed, is_creator, user_id, avatar_type, avatar_icon, avatar_url, proof_id, created_at, updated_at';
  const baseVals: D1Value[] = [
    memberId,
    roomId,
    str(data.name) ?? '',
    str(data.rank),
    str(data.status) ?? 'approved',
    str(data.roomCode) ?? '',
    data.preAllowed === undefined ? null : bool01(data.preAllowed),
    bool01(data.isCreator),
    str(data.userId),
    str(data.avatarType),
    str(data.avatarIcon),
    str(data.avatarUrl),
    str(data.proofId) ?? '',
    toMs(data.createdAt) ?? 0,
    toMs(data.updatedAt) ?? toMs(data.createdAt) ?? 0,
  ];
  const memberType =
    data.memberType === 'human' || data.memberType === 'ai'
      ? data.memberType
      : null;
  const cols = memberType ? `${baseCols}, member_type` : baseCols;
  const vals = memberType ? [...baseVals, memberType] : baseVals;
  const marks = vals.map(() => '?').join(', ');
  return db
    .prepare(`INSERT INTO room_members (${cols}) VALUES (${marks})`)
    .bind(...vals);
}

// 0009 — same conditional-column rule for join_requests.member_type.
function joinRequestInsertStmt(
  db: D1DatabaseLike,
  roomId: string,
  requestId: string,
  data: Record<string, unknown>
) {
  const baseCols =
    'request_id, room_id, name, requested_rank, room_code, uid, avatar_type, avatar_icon, avatar_url, created_at';
  const baseVals: D1Value[] = [
    requestId,
    roomId,
    str(data.name) ?? '',
    str(data.requestedRank),
    str(data.roomCode) ?? '',
    str(data.uid),
    str(data.avatarType),
    str(data.avatarIcon),
    str(data.avatarUrl),
    toMs(data.createdAt) ?? 0,
  ];
  const memberType =
    data.memberType === 'human' || data.memberType === 'ai'
      ? data.memberType
      : null;
  const cols = memberType ? `${baseCols}, member_type` : baseCols;
  const vals = memberType ? [...baseVals, memberType] : baseVals;
  const marks = vals.map(() => '?').join(', ');
  return db
    .prepare(`INSERT INTO join_requests (${cols}) VALUES (${marks})`)
    .bind(...vals);
}

export class D1ChatStore implements ChatStore {
  readonly kind = 'd1' as const;
  constructor(private db: D1DatabaseLike) {}

  // --- platform config ------------------------------------------------------
  async getPlatformConfig(): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT value_json FROM platform_config WHERE config_id = ?')
      .bind('chatapi')
      .first<{ value_json: string }>();
    if (!row) return null;
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(row.value_json);
    } catch {
      data = {};
    }
    return { id: 'chatapi', data };
  }
  async getDeveloperConfig(): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT value_json FROM platform_config WHERE config_id = ?')
      .bind('developer')
      .first<{ value_json: string }>();
    if (!row) return null;
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(row.value_json);
    } catch {
      data = {};
    }
    return { id: 'developer', data };
  }
  async putPlatformConfig(
    configId: string,
    flags: Record<string, unknown>,
    updatedAtMs: number
  ): Promise<void> {
    await insertOrReplace(this.db, 'platform_config', [
      ['config_id', configId],
      ['value_json', JSON.stringify(flags)],
      ['updated_at', updatedAtMs],
    ]);
  }
  async putDeveloperConfig(uid: string, updatedAtMs: number): Promise<void> {
    await insertOrReplace(this.db, 'platform_config', [
      ['config_id', 'developer'],
      ['value_json', JSON.stringify({ uid })],
      ['updated_at', updatedAtMs],
    ]);
  }

  // --- push notifications (SPEC-NOTIF-1.1.0 §8, migration 0004) ------------
  private static pushSubRow(r: Record<string, unknown>): PushSubscriptionRecord {
    return {
      endpoint: String(r.endpoint),
      uid: String(r.uid),
      p256dh: String(r.p256dh),
      auth: String(r.auth),
      fcmToken: typeof r.fcm_token === 'string' ? r.fcm_token : null,
      createdAtMs: (r.created_at as number) ?? 0,
      lastSeenAtMs: (r.last_seen_at as number) ?? 0,
    };
  }
  async listPushSubscriptions(uid: string): Promise<PushSubscriptionRecord[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM push_subscriptions WHERE uid = ? ORDER BY created_at ASC')
      .bind(uid)
      .all<Record<string, unknown>>();
    return results.map(D1ChatStore.pushSubRow);
  }
  async listPushSubscriptionsForUsers(
    uids: string[]
  ): Promise<Record<string, PushSubscriptionRecord[]>> {
    const out: Record<string, PushSubscriptionRecord[]> = {};
    if (uids.length === 0) return out;
    const placeholders = uids.map(() => '?').join(', ');
    const { results } = await this.db
      .prepare(
        `SELECT * FROM push_subscriptions WHERE uid IN (${placeholders}) ORDER BY created_at ASC`
      )
      .bind(...uids)
      .all<Record<string, unknown>>();
    for (const row of results.map(D1ChatStore.pushSubRow)) {
      (out[row.uid] ??= []).push(row);
    }
    return out;
  }
  async upsertPushSubscription(
    sub: { endpoint: string; uid: string; p256dh: string; auth: string },
    nowMs: number
  ): Promise<void> {
    // ON CONFLICT keeps the original created_at; only the keys, the
    // owner and last_seen_at move. INSERT OR REPLACE would reset
    // created_at on every refresh.
    await this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, uid, p256dh, auth, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           uid = excluded.uid,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           last_seen_at = excluded.last_seen_at`
      )
      .bind(sub.endpoint, sub.uid, sub.p256dh, sub.auth, nowMs, nowMs)
      .run();
    // SPEC-PUSHFIX-1.0.0: per-user cap. Keep the most recently seen
    // subscriptions (the client refreshes last_seen_at on every app
    // open, so active devices survive) and trim the rest — one
    // account can no longer accumulate unbounded endpoints for the
    // fan-out to POST to. Also cleans up any pre-fix excess on the
    // owner's next registration.
    await this.db
      .prepare(
        `DELETE FROM push_subscriptions
         WHERE uid = ?
           AND endpoint NOT IN (
             SELECT endpoint FROM push_subscriptions
             WHERE uid = ?
             ORDER BY last_seen_at DESC, created_at DESC, endpoint DESC
             LIMIT ?
           )`
      )
      .bind(sub.uid, sub.uid, MAX_PUSH_SUBSCRIPTIONS_PER_USER)
      .run();
  }
  async deletePushSubscription(endpoint: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM push_subscriptions WHERE endpoint = ?')
      .bind(endpoint)
      .run();
  }
  async deletePushSubscriptionsForUser(uid: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM push_subscriptions WHERE uid = ?')
      .bind(uid)
      .run();
  }
  async getPushSetting(uid: string): Promise<boolean | null> {
    const row = await this.db
      .prepare('SELECT enabled FROM push_settings WHERE uid = ?')
      .bind(uid)
      .first<{ enabled: number }>();
    if (!row) return null;
    return row.enabled === 1;
  }
  async putPushSetting(uid: string, enabled: boolean, nowMs: number): Promise<void> {
    await insertOrReplace(this.db, 'push_settings', [
      ['uid', uid],
      ['enabled', enabled ? 1 : 0],
      ['updated_at', nowMs],
    ]);
  }
  async getPushMute(uid: string, roomId: string): Promise<boolean | null> {
    const row = await this.db
      .prepare('SELECT muted FROM push_mutes WHERE uid = ? AND room_id = ?')
      .bind(uid, roomId)
      .first<{ muted: number }>();
    if (!row) return null;
    return row.muted === 1;
  }
  async putPushMute(
    uid: string,
    roomId: string,
    muted: boolean,
    nowMs: number
  ): Promise<void> {
    await insertOrReplace(this.db, 'push_mutes', [
      ['uid', uid],
      ['room_id', roomId],
      ['muted', muted ? 1 : 0],
      ['updated_at', nowMs],
    ]);
  }
  async deletePushMute(uid: string, roomId: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM push_mutes WHERE uid = ? AND room_id = ?')
      .bind(uid, roomId)
      .run();
  }

  // --- users + username claims -----------------------------------------------
  async getUser(uid: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM users WHERE uid = ?')
      .bind(uid)
      .first<Record<string, unknown>>();
    return row ? userDoc(row) : null;
  }
  async putUser(uid: string, data: Record<string, unknown>): Promise<void> {
    await insertOrReplace(this.db, 'users', [
      ['uid', uid],
      ['username', str(data.username) ?? ''],
      ['username_lower', str(data.usernameLower) ?? (str(data.username) ?? '').toLowerCase()],
      ['display_name', str(data.displayName) ?? str(data.username) ?? ''],
      ['is_developer', bool01(data.isDeveloper)],
      ['status', str(data.status)],
      ['avatar_type', str(data.avatarType)],
      ['avatar_icon', str(data.avatarIcon)],
      ['avatar_url', str(data.avatarUrl)],
      ['room_profile_completed',
        data.roomProfileCompleted === undefined ? null : bool01(data.roomProfileCompleted)],
      ['active_session_id', str(data.activeSessionId)],
      ['created_at', toMs(data.createdAt) ?? 0],
      ['updated_at', toMs(data.updatedAt) ?? toMs(data.createdAt) ?? 0],
    ]);
  }
  async patchUser(uid: string, patch: Record<string, unknown>): Promise<boolean> {
    const map: Record<string, [string, D1Value]> = {
      username: ['username', str(patch.username)],
      usernameLower: ['username_lower', str(patch.usernameLower)],
      displayName: ['display_name', str(patch.displayName)],
      isDeveloper: ['is_developer', bool01(patch.isDeveloper)],
      status: ['status', str(patch.status)],
      avatarType: ['avatar_type', str(patch.avatarType)],
      avatarIcon: ['avatar_icon', str(patch.avatarIcon)],
      avatarUrl: ['avatar_url', str(patch.avatarUrl)],
      roomProfileCompleted: [
        'room_profile_completed',
        patch.roomProfileCompleted === undefined ? null : bool01(patch.roomProfileCompleted),
      ],
      activeSessionId: ['active_session_id', str(patch.activeSessionId)],
      updatedAt: ['updated_at', toMs(patch.updatedAt)],
    };
    const set: Array<[string, D1Value]> = [];
    for (const key of Object.keys(patch)) {
      if (map[key]) set.push(map[key]);
    }
    return updateRow(this.db, 'users', set, 'uid = ?', [uid]);
  }
  async listUsers(limit: number, cursor?: string): Promise<FirestoreDoc[]> {
    const page = decodePageCursor(cursor ?? '');
    if (page) {
      const { results } = await this.db
        .prepare(
          'SELECT * FROM users WHERE (created_at < ? OR (created_at = ? AND uid < ?)) ORDER BY created_at DESC, uid DESC LIMIT ?'
        )
        .bind(page.t, page.t, page.id, limit)
        .all<Record<string, unknown>>();
      return results.map(userDoc);
    }
    const { results } = await this.db
      .prepare('SELECT * FROM users ORDER BY created_at DESC, uid DESC LIMIT ?')
      .bind(limit)
      .all<Record<string, unknown>>();
    return results.map(userDoc);
  }
  async getUsernameClaim(hash: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM usernames WHERE username_hash = ?')
      .bind(hash)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: row.username_hash as string,
      data: {
        uid: row.uid,
        username: row.username,
        createdAt: msToDate(row.created_at as number),
      },
    };
  }
  async putUsernameClaim(
    hash: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await insertOrReplace(this.db, 'usernames', [
      ['username_hash', hash],
      ['uid', str(data.uid) ?? ''],
      ['username', str(data.username) ?? ''],
      ['created_at', toMs(data.createdAt) ?? 0],
    ]);
  }
  async claimUsernameBundle(
    hash: string,
    claimData: Record<string, unknown>,
    uid: string,
    userData: Record<string, unknown>
  ): Promise<'ok' | 'taken'> {
    const existing = await this.getUsernameClaim(hash);
    if (existing && existing.data.uid !== uid) return 'taken';
    // Same-uid re-claim is idempotent: the name is already theirs
    // (orphan repair / double submit) — only ensure the users row
    // exists, never re-insert the claim.
    const sameUid = !!existing;
    try {
      await this.db.batch([
        ...(sameUid
          ? []
          : [
              this.db
                .prepare(
                  'INSERT INTO usernames (username_hash, uid, username, created_at) VALUES (?, ?, ?, ?)'
                )
                .bind(
                  hash,
                  str(claimData.uid) ?? uid,
                  str(claimData.username) ?? '',
                  toMs(claimData.createdAt) ?? 0
                ),
            ]),
        this.db
          .prepare(
            'INSERT INTO users (uid, username, username_lower, display_name, is_developer, status, avatar_type, avatar_icon, avatar_url, room_profile_completed, active_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid) DO NOTHING'
          )
          .bind(
            uid,
            str(userData.username) ?? '',
            str(userData.usernameLower) ?? (str(userData.username) ?? '').toLowerCase(),
            str(userData.displayName) ?? str(userData.username) ?? '',
            bool01(userData.isDeveloper),
            str(userData.status),
            str(userData.avatarType),
            str(userData.avatarIcon),
            str(userData.avatarUrl),
            userData.roomProfileCompleted === undefined
              ? null
              : bool01(userData.roomProfileCompleted),
            str(userData.activeSessionId),
            toMs(userData.createdAt) ?? 0,
            toMs(userData.updatedAt) ?? toMs(userData.createdAt) ?? 0
          ),
      ]);
      return 'ok';
    } catch (e) {
      // S8 (fix round D1-1.0.1): only a UNIQUE-constraint failure
      // means "taken" — any other D1 error (disk full, locked,
      // malformed batch) must surface as a 500 via the caller's
      // isStoreError catch, not masquerade as a 409. The shim wraps
      // errors in D1Error ('D1 request failed: <original>'), and
      // real D1 surfaces 'UNIQUE constraint failed' the same way,
      // so message matching is the available signal.
      const msg = e instanceof Error ? e.message : String(e);
      if (/UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(msg)) {
        return 'taken';
      }
      throw e;
    }
  }

  // --- rooms ------------------------------------------------------------------
  async getRoom(roomId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM rooms WHERE room_id = ?')
      .bind(roomId)
      .first<Record<string, unknown>>();
    return row ? roomDoc(row) : null;
  }
  async putRoom(roomId: string, data: Record<string, unknown>): Promise<void> {
    await insertOrReplace(this.db, 'rooms', [
      ['room_id', roomId],
      ['name', str(data.name) ?? ''],
      ['description', str(data.description)],
      ['code', str(data.code)],
      ['creator_token', str(data.creatorToken)],
      ['creator_uid', str(data.creatorUid)],
      ['ranks', data.ranks === undefined ? null : JSON.stringify(data.ranks)],
      ['proof_id', str(data.proofId)],
      ['members_version', int(data.membersVersion) ?? 0],
      // F-QA2-1: migrated rooms start at 0 (0002 DEFAULT 0).
      ['messages_version', int(data.messagesVersion) ?? 0],
      ['created_at', toMs(data.createdAt) ?? 0],
      ['updated_at', toMs(data.updatedAt)],
    ]);
  }
  async listRoomsPublic(q: string | null, limit: number): Promise<FirestoreDoc[]> {
    // Public search: name + description only, exactly like the legacy
    // roomSearch collection — the join code and creator identity must
    // never leak into a public listing.
    // S6 (fix round D1-1.0.1): the query is a LIKE prefix pattern, so
    // a user-typed % or _ would act as a wildcard ('100%' matching
    // '100X Club'). Escape \, % and _ in the query and use ESCAPE '\'
    // so the search is a literal prefix match like the Firestore
    // reference store's startsWith.
    const escaped =
      q === null ? null : q.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
    const { results } = await this.db
      .prepare(
        "SELECT room_id, name, description, created_at, updated_at FROM rooms WHERE (? IS NULL OR name LIKE ? || ? ESCAPE '\\') ORDER BY created_at DESC LIMIT ?"
      )
      .bind(escaped, escaped, '%', limit)
      .all<Record<string, unknown>>();
    return results.map((r) => {
      const data: Record<string, unknown> = {
        name: r.name,
        createdAt: msToDate(r.created_at as number),
      };
      putIfPresent(data, 'description', r.description);
      putIfPresent(data, 'updatedAt', msToDate(r.updated_at as number | null));
      return { id: r.room_id as string, data };
    });
  }
  async listRoomsAdmin(limit: number, cursor?: string): Promise<FirestoreDoc[]> {
    const page = decodePageCursor(cursor ?? '');
    if (page) {
      const { results } = await this.db
        .prepare(
          'SELECT * FROM rooms WHERE (created_at < ? OR (created_at = ? AND room_id < ?)) ORDER BY created_at DESC, room_id DESC LIMIT ?'
        )
        .bind(page.t, page.t, page.id, limit)
        .all<Record<string, unknown>>();
      return results.map(roomDoc);
    }
    const { results } = await this.db
      .prepare('SELECT * FROM rooms ORDER BY created_at DESC, room_id DESC LIMIT ?')
      .bind(limit)
      .all<Record<string, unknown>>();
    return results.map(roomDoc);
  }
  async patchRoom(roomId: string, patch: Record<string, unknown>): Promise<boolean> {
    const map: Record<string, [string, D1Value]> = {
      name: ['name', str(patch.name)],
      description: ['description', str(patch.description)],
      code: ['code', str(patch.code)],
      creatorToken: ['creator_token', str(patch.creatorToken)],
      creatorUid: ['creator_uid', str(patch.creatorUid)],
      ranks: ['ranks', patch.ranks === undefined ? null : JSON.stringify(patch.ranks)],
      proofId: ['proof_id', str(patch.proofId)],
      updatedAt: ['updated_at', toMs(patch.updatedAt)],
      membersVersion: ['members_version', int(patch.membersVersion)],
      // F-QA2-1: same mapping as membersVersion, for the seam.
      messagesVersion: ['messages_version', int(patch.messagesVersion)],
      chatMode: ['chat_mode', patch.chatMode === 'vip' ? 'vip' : 'normal'],
      vipSpeakers: ['vip_speakers', patch.vipSpeakers === undefined ? null : JSON.stringify(patch.vipSpeakers)],
      vipUntil: ['vip_until', int(patch.vipUntil)],
      taskSourceUid: ['task_source_uid', str(patch.taskSourceUid)],
      dailyBudget: ['daily_budget', int(patch.dailyBudget)],
      memberMessageLimits: ['member_message_limits', patch.memberMessageLimits === undefined ? null : JSON.stringify(patch.memberMessageLimits)],
      memberLimitExemptUids: ['member_limit_exempt_uids', patch.memberLimitExemptUids === undefined ? null : JSON.stringify(patch.memberLimitExemptUids)],
    };
    const set: Array<[string, D1Value]> = [];
    for (const key of Object.keys(patch)) {
      if (map[key]) set.push(map[key]);
    }
    return updateRow(this.db, 'rooms', set, 'room_id = ?', [roomId]);
  }
  async bumpMembersVersion(roomId: string): Promise<void> {
    await this.db
      .prepare('UPDATE rooms SET members_version = members_version + 1 WHERE room_id = ?')
      .bind(roomId)
      .run();
  }
  // F-QA2-1: one counter, bumped by the write handlers after every
  // successful message mutation (send/edit/delete).
  async bumpMessagesVersion(roomId: string): Promise<void> {
    await this.db
      .prepare('UPDATE rooms SET messages_version = messages_version + 1 WHERE room_id = ?')
      .bind(roomId)
      .run();
  }

  // --- per-user room pointers ---------------------------------------------------
  async getUserRoomEntry(uid: string, roomId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM user_rooms WHERE uid = ? AND room_id = ?')
      .bind(uid, roomId)
      .first<Record<string, unknown>>();
    return row ? userRoomDoc(row) : null;
  }
  async putUserRoomEntry(
    uid: string,
    roomId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await insertOrReplace(this.db, 'user_rooms', [
      ['uid', uid],
      ['room_id', roomId],
      ['room_name', str(data.roomName) ?? str(data.room_name) ?? ''],
      ['role', str(data.role) ?? 'member'],
      ['room_code', str(data.roomCode) ?? ''],
      ['creator_token', str(data.creatorToken)],
      ['member_id', str(data.memberId)],
      ['request_id', str(data.requestId)],
      ['member_name', str(data.memberName) ?? ''],
      ['rank', str(data.rank)],
      ['last_read_at', toMs(data.lastReadAt)],
      ['updated_at', toMs(data.updatedAt) ?? 0],
    ]);
  }
  async listRoomUserEntries(roomId: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM user_rooms WHERE room_id = ? ORDER BY updated_at DESC')
      .bind(roomId)
      .all<Record<string, unknown>>();
    return results.map(userRoomDoc);
  }
  async listUserRooms(uid: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM user_rooms WHERE uid = ? ORDER BY updated_at DESC')
      .bind(uid)
      .all<Record<string, unknown>>();
    return results.map(userRoomDoc);
  }
  // SPEC-DELUSER-ROOMS §A1 — batched pointer read for the dashboard:
  // one statement serves a whole page of users (no N+1). The window
  // COUNT(*) OVER (PARTITION BY uid) is the TRUE per-user total
  // (uncapped, computed over exactly the filtered rows); `links` is
  // capped at MAX_USER_ROOM_LINKS per user. role IN ('creator',
  // 'member') only — pending/rejected/removed are not membership.
  // The EXISTS clause drops pointers whose room no longer exists.
  async listUserRoomsForUids(uids: string[]): Promise<UserRoomLinks> {
    const links: UserRoomLinkRow[] = [];
    const totals: Record<string, number> = {};
    const unique = [...new Set(uids.filter((u) => typeof u === 'string' && u))];
    if (unique.length === 0) return { links, totals };
    for (const uid of unique) totals[uid] = 0;
    const placeholders = unique.map(() => '?').join(', ');
    const { results } = await this.db
      .prepare(
        `SELECT uid, room_id, room_name, role, COUNT(*) OVER (PARTITION BY uid) AS total
         FROM user_rooms
         WHERE uid IN (${placeholders}) AND role IN ('creator', 'member')
           AND EXISTS (SELECT 1 FROM rooms WHERE rooms.room_id = user_rooms.room_id)
         ORDER BY uid, updated_at DESC, room_id DESC`
      )
      .bind(...unique)
      .all<Record<string, unknown>>();
    const kept = new Map<string, number>();
    for (const r of results) {
      const uid = String(r.uid);
      totals[uid] = Number(r.total ?? 0);
      const n = kept.get(uid) ?? 0;
      if (n >= MAX_USER_ROOM_LINKS) continue;
      kept.set(uid, n + 1);
      links.push({
        uid,
        roomId: String(r.room_id),
        roomName: typeof r.room_name === 'string' ? r.room_name : '',
        role: typeof r.role === 'string' ? r.role : 'member',
      });
    }
    return { links, totals };
  }
  // SPEC-DELUSER-ROOMS §B2 — the (room, message) pairs a user posted.
  // Read BEFORE deleteUserCascade (the rows are gone afterwards).
  async listUserMessageRefs(uid: string): Promise<Array<{ roomId: string; messageId: string }>> {
    const { results } = await this.db
      .prepare(
        'SELECT room_id, message_id FROM room_messages WHERE sender_uid = ? ORDER BY room_id, message_id'
      )
      .bind(uid)
      .all<Record<string, unknown>>();
    return results.map((r) => ({
      roomId: String(r.room_id),
      messageId: String(r.message_id),
    }));
  }
  async deleteUserRoomEntry(uid: string, roomId: string): Promise<boolean> {
    const res = await this.db
      .prepare('DELETE FROM user_rooms WHERE uid = ? AND room_id = ?')
      .bind(uid, roomId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // --- room members ---------------------------------------------------------------
  async getRoomMember(roomId: string, memberId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM room_members WHERE room_id = ? AND member_id = ?')
      .bind(roomId, memberId)
      .first<Record<string, unknown>>();
    return row ? memberDoc(row) : null;
  }
  async putRoomMember(
    roomId: string,
    memberId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await insertOrReplace(this.db, 'room_members', [
      ['member_id', memberId],
      ['room_id', roomId],
      ['name', str(data.name) ?? ''],
      ['rank', str(data.rank)],
      ['status', str(data.status) ?? 'approved'],
      ['room_code', str(data.roomCode) ?? ''],
      ['pre_allowed', data.preAllowed === undefined ? null : bool01(data.preAllowed)],
      ['is_creator', bool01(data.isCreator)],
      ['user_id', str(data.userId)],
      ['avatar_type', str(data.avatarType)],
      ['avatar_icon', str(data.avatarIcon)],
      ['avatar_url', str(data.avatarUrl)],
      ['proof_id', str(data.proofId) ?? ''],
      ['created_at', toMs(data.createdAt) ?? 0],
      ['updated_at', toMs(data.updatedAt) ?? toMs(data.createdAt) ?? 0],
      // 0009: only when declared (see memberInsertStmt).
      ...(data.memberType === 'human' || data.memberType === 'ai'
        ? [['member_type', data.memberType] as [string, D1Value]]
        : []),
    ]);
  }
  async listRoomMembers(roomId: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM room_members WHERE room_id = ? ORDER BY created_at ASC')
      .bind(roomId)
      .all<Record<string, unknown>>();
    return results.map(memberDoc);
  }
  async countRoomMembers(roomId: string): Promise<number> {
    const row = await this.db
      .prepare('SELECT COUNT(*) AS n FROM room_members WHERE room_id = ?')
      .bind(roomId)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }
  async findRoomMemberByUser(roomId: string, uid: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare(
        "SELECT * FROM room_members WHERE room_id = ? AND user_id = ? AND status = 'approved' ORDER BY created_at ASC LIMIT 1"
      )
      .bind(roomId, uid)
      .first<Record<string, unknown>>();
    return row ? memberDoc(row) : null;
  }
  async patchRoomMember(
    roomId: string,
    memberId: string,
    patch: Record<string, unknown>
  ): Promise<boolean> {
    const map: Record<string, [string, D1Value]> = {
      name: ['name', str(patch.name)],
      rank: ['rank', str(patch.rank)],
      status: ['status', str(patch.status)],
      roomCode: ['room_code', str(patch.roomCode)],
      preAllowed: ['pre_allowed', patch.preAllowed === undefined ? null : bool01(patch.preAllowed)],
      isCreator: ['is_creator', bool01(patch.isCreator)],
      userId: ['user_id', str(patch.userId)],
      avatarType: ['avatar_type', str(patch.avatarType)],
      avatarIcon: ['avatar_icon', str(patch.avatarIcon)],
      avatarUrl: ['avatar_url', str(patch.avatarUrl)],
      proofId: ['proof_id', str(patch.proofId)],
      memberType: [
        'member_type',
        patch.memberType === 'human' || patch.memberType === 'ai'
          ? patch.memberType
          : null,
      ],
      updatedAt: ['updated_at', toMs(patch.updatedAt)],
    };
    const set: Array<[string, D1Value]> = [];
    for (const key of Object.keys(patch)) {
      if (map[key]) set.push(map[key]);
    }
    return updateRow(this.db, 'room_members', set, 'room_id = ? AND member_id = ?', [
      roomId,
      memberId,
    ]);
  }

  // --- messages ------------------------------------------------------------------------
  async getMessage(roomId: string, messageId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM room_messages WHERE room_id = ? AND message_id = ?')
      .bind(roomId, messageId)
      .first<Record<string, unknown>>();
    return row ? messageDoc(row) : null;
  }
  async listMessagesAfter(
    roomId: string,
    afterId: string | null,
    limit: number
  ): Promise<MessagesPage> {
    // SPEC §6.2 — the indexed cursor query on idx_messages_room_ts.
    // The Fix5 full-list read dies here: only new rows + the cursor
    // lookup are scanned.
    let cursorTs: number | null = null;
    if (afterId) {
      const cursor = await this.db
        .prepare('SELECT ts FROM room_messages WHERE room_id = ? AND message_id = ?')
        .bind(roomId, afterId)
        .first<{ ts: number }>();
      if (cursor) cursorTs = cursor.ts;
    }
    const pageSize = limit + 1;
    let rows: Record<string, unknown>[];
    // S1 (fix round D1-1.0.1, spec §5/§8.2 A6): ts-less docs are
    // copied as ts=0 (the schema is NOT NULL) but the Firestore
    // orderBy contract excluded them from reads — so do the D1 reads
    // (ts > 0), or a migrated ts-less doc surfaces first as a 1970
    // message.
    if (afterId && cursorTs !== null) {
      ({ results: rows } = await this.db
        .prepare(
          'SELECT * FROM room_messages WHERE room_id = ? AND ts > 0 AND (ts > ? OR (ts = ? AND message_id > ?)) ORDER BY ts ASC, message_id ASC LIMIT ?'
        )
        .bind(roomId, cursorTs, cursorTs, afterId, pageSize)
        .all<Record<string, unknown>>());
    } else {
      ({ results: rows } = await this.db
        .prepare(
          'SELECT * FROM room_messages WHERE room_id = ? AND ts > 0 ORDER BY ts ASC, message_id ASC LIMIT ?'
        )
        .bind(roomId, pageSize)
        .all<Record<string, unknown>>());
    }
    const hasMore = rows.length > limit;
    return { docs: rows.slice(0, limit).map(messageDoc), hasMore };
  }
  async listLatestMessages(roomId: string, limit: number): Promise<MessagesPage> {
    const { results: rows } = await this.db
      .prepare(
        'SELECT * FROM room_messages WHERE room_id = ? AND ts > 0 ORDER BY ts DESC, message_id DESC LIMIT ?'
      )
      .bind(roomId, limit + 1)
      .all<Record<string, unknown>>();
    const hasMore = rows.length > limit;
    return { docs: rows.slice(0, limit).reverse().map(messageDoc), hasMore };
  }
  async listMessagesBySender(
    roomId: string,
    senderUid: string,
    limit: number
  ): Promise<MessagesPage> {
    const { results: rows } = await this.db
      .prepare(
        'SELECT * FROM room_messages WHERE room_id = ? AND sender_uid = ? AND ts > 0 ORDER BY ts DESC, message_id DESC LIMIT ?'
      )
      .bind(roomId, senderUid, limit + 1)
      .all<Record<string, unknown>>();
    return { docs: rows.slice(0, limit).map(messageDoc), hasMore: rows.length > limit };
  }
  async listRoomMessages(roomId: string, limit: number): Promise<FirestoreDoc[]> {
    // S1: ts<=0 rows (migrated ts-less docs) are excluded — see
    // listMessagesAfter.
    const { results } = await this.db
      .prepare(
        'SELECT * FROM room_messages WHERE room_id = ? AND ts > 0 ORDER BY ts ASC, message_id ASC LIMIT ?'
      )
      .bind(roomId, limit)
      .all<Record<string, unknown>>();
    return results.map(messageDoc);
  }
  async createMessage(
    roomId: string,
    messageId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await insertOrReplace(this.db, 'room_messages', [
        ['message_id', messageId],
        ['room_id', roomId],
        ['sender_name', str(data.senderName) ?? ''],
        ['sender_rank', str(data.senderRank)],
        ['member_id', str(data.memberId) ?? ''],
        ['sender_uid', str(data.senderUid)],
        ['sender_avatar_type', str(data.senderAvatarType)],
        ['sender_avatar_icon', str(data.senderAvatarIcon)],
        ['sender_avatar_url', str(data.senderAvatarUrl)],
        ['text', str(data.text)],
        ['media_type', str(data.mediaType)],
        ['media_url', str(data.mediaUrl)],
        ['media_thumb_url', str(data.mediaThumbUrl)],
        // 0009: voice duration only when present (pre-migration safe).
        ...(typeof data.mediaDurationSec === 'number' &&
        Number.isFinite(data.mediaDurationSec) &&
        data.mediaDurationSec > 0
          ? [['media_duration_sec', data.mediaDurationSec] as [string, D1Value]]
          : []),
        ['reply_to_message_id', str(data.replyToMessageId)],
        ['edited', data.edited === undefined ? null : bool01(data.edited)],
        ['mentions', data.mentions === undefined ? null : JSON.stringify(data.mentions)],
        ['via_api', data.viaApi === undefined ? null : bool01(data.viaApi)],
        ['ts', toMs(data.ts) ?? 0],
        ['room_code', str(data.roomCode) ?? ''],
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async patchMessage(
    roomId: string,
    messageId: string,
    patch: Record<string, unknown>
  ): Promise<boolean> {
    const map: Record<string, [string, D1Value]> = {
      text: ['text', str(patch.text)],
      edited: ['edited', bool01(patch.edited)],
      mentions: ['mentions', patch.mentions === undefined ? null : JSON.stringify(patch.mentions)],
      replyToMessageId: ['reply_to_message_id', str(patch.replyToMessageId)],
    };
    const set: Array<[string, D1Value]> = [];
    for (const key of Object.keys(patch)) {
      if (map[key]) set.push(map[key]);
    }
    return updateRow(this.db, 'room_messages', set, 'room_id = ? AND message_id = ?', [
      roomId,
      messageId,
    ]);
  }
  async deleteMessage(roomId: string, messageId: string): Promise<boolean> {
    const res = await this.db
      .prepare('DELETE FROM room_messages WHERE room_id = ? AND message_id = ?')
      .bind(roomId, messageId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // --- join requests / decisions / history / proofs -----------------------------------------
  async getJoinRequest(roomId: string, requestId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM join_requests WHERE room_id = ? AND request_id = ?')
      .bind(roomId, requestId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: row.request_id as string,
      data: {
        name: row.name,
        roomCode: row.room_code,
        createdAt: msToDate(row.created_at as number),
        ...(row.requested_rank ? { requestedRank: row.requested_rank } : {}),
        ...(row.uid ? { uid: row.uid } : {}),
        ...(row.avatar_type ? { avatarType: row.avatar_type } : {}),
        ...(row.avatar_icon ? { avatarIcon: row.avatar_icon } : {}),
        ...(row.avatar_url ? { avatarUrl: row.avatar_url } : {}),
        ...(row.member_type === 'human' || row.member_type === 'ai'
          ? { memberType: row.member_type }
          : {}),
      },
    };
  }
  async listJoinRequests(roomId: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM join_requests WHERE room_id = ? ORDER BY created_at ASC')
      .bind(roomId)
      .all<Record<string, unknown>>();
    return Promise.all(results.map((r) => this.getJoinRequest(roomId, r.request_id as string) as Promise<FirestoreDoc>));
  }
  async createJoinRequest(
    roomId: string,
    requestId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await insertOrReplace(this.db, 'join_requests', [
        ['request_id', requestId],
        ['room_id', roomId],
        ['name', str(data.name) ?? ''],
        ['requested_rank', str(data.requestedRank)],
        ['room_code', str(data.roomCode) ?? ''],
        ['uid', str(data.uid)],
        ['avatar_type', str(data.avatarType)],
        ['avatar_icon', str(data.avatarIcon)],
        ['avatar_url', str(data.avatarUrl)],
        ['created_at', toMs(data.createdAt) ?? 0],
        ...(data.memberType === 'human' || data.memberType === 'ai'
          ? [['member_type', data.memberType] as [string, D1Value]]
          : []),
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async deleteJoinRequest(roomId: string, requestId: string): Promise<boolean> {
    const res = await this.db
      .prepare('DELETE FROM join_requests WHERE room_id = ? AND request_id = ?')
      .bind(roomId, requestId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
  async getDecision(roomId: string, requestId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM decisions WHERE room_id = ? AND request_id = ?')
      .bind(roomId, requestId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: row.request_id as string,
      data: {
        requestId: row.request_id,
        name: row.name,
        status: row.status,
        uid: row.uid,
        proofId: row.proof_id,
        ts: msToDate(row.ts as number),
        ...(row.member_id ? { memberId: row.member_id } : {}),
      },
    };
  }
  async createDecision(
    roomId: string,
    requestId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await insertOrReplace(this.db, 'decisions', [
        ['request_id', requestId],
        ['room_id', roomId],
        ['member_id', str(data.memberId)],
        ['name', str(data.name) ?? ''],
        ['status', str(data.status) ?? 'approved'],
        ['uid', str(data.uid) ?? ''],
        ['proof_id', str(data.proofId) ?? ''],
        ['ts', toMs(data.ts) ?? 0],
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async listDecisions(roomId: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM decisions WHERE room_id = ? ORDER BY ts ASC')
      .bind(roomId)
      .all<Record<string, unknown>>();
    return Promise.all(results.map((r) => this.getDecision(roomId, r.request_id as string) as Promise<FirestoreDoc>));
  }
  async createMemberHistory(
    roomId: string,
    historyId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await insertOrReplace(this.db, 'member_history', [
        ['history_id', historyId],
        ['room_id', roomId],
        ['member_id', str(data.memberId) ?? ''],
        ['member_name', str(data.memberName) ?? ''],
        ['event_type', str(data.eventType) ?? 'joined'],
        ['rank', str(data.rank)],
        ['previous_rank', str(data.previousRank)],
        ['room_code', str(data.roomCode) ?? ''],
        ['proof_id', str(data.proofId) ?? ''],
        ['ts', toMs(data.ts) ?? 0],
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async listMemberHistory(roomId: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM member_history WHERE room_id = ? ORDER BY ts ASC')
      .bind(roomId)
      .all<Record<string, unknown>>();
    return results.map((r) => ({
      id: r.history_id as string,
      data: {
        memberId: r.member_id,
        memberName: r.member_name,
        eventType: r.event_type,
        roomCode: r.room_code,
        proofId: r.proof_id,
        ts: msToDate(r.ts as number),
        ...(r.rank ? { rank: r.rank } : {}),
        ...(r.previous_rank ? { previousRank: r.previous_rank } : {}),
      },
    }));
  }
  async createCreatorProof(
    roomId: string,
    proofId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await insertOrReplace(this.db, 'creator_proofs', [
        ['proof_id', proofId],
        ['room_id', roomId],
        ['creator_token', str(data.creatorToken) ?? ''],
        ['action', str(data.action) ?? ''],
        ['target_id', str(data.targetId) ?? ''],
        ['ts', toMs(data.ts) ?? 0],
      ]);
      return true;
    } catch {
      return false;
    }
  }

  // --- icon claims -----------------------------------------------------------------
  async getIconClaim(roomId: string, iconId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM icon_claims WHERE room_id = ? AND icon_id = ?')
      .bind(roomId, iconId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: row.icon_id as string,
      data: {
        memberId: row.member_id,
        userId: row.user_id,
        createdAt: msToDate(row.created_at as number),
      },
    };
  }
  async listIconClaims(roomId: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM icon_claims WHERE room_id = ? ORDER BY icon_id ASC')
      .bind(roomId)
      .all<Record<string, unknown>>();
    return results.map((r) => ({
      id: r.icon_id as string,
      data: {
        memberId: r.member_id,
        userId: r.user_id,
        createdAt: msToDate(r.created_at as number),
      },
    }));
  }
  async claimIcon(
    roomId: string,
    iconId: string,
    memberId: string,
    userId: string,
    createdAtMs: number
  ): Promise<'ok' | 'taken'> {
    const existing = await this.getIconClaim(roomId, iconId);
    if (existing && existing.data.memberId !== memberId) return 'taken';
    if (existing) return 'ok';
    try {
      await this.db.batch([
        this.db
          .prepare('DELETE FROM icon_claims WHERE room_id = ? AND member_id = ?')
          .bind(roomId, memberId),
        this.db
          .prepare(
            'INSERT INTO icon_claims (room_id, icon_id, member_id, user_id, created_at) VALUES (?, ?, ?, ?, ?)'
          )
          .bind(roomId, iconId, memberId, userId, createdAtMs),
        this.db
          .prepare(
            "UPDATE room_members SET avatar_type = 'icon', avatar_icon = ? WHERE room_id = ? AND member_id = ?"
          )
          .bind(iconId, roomId, memberId),
      ]);
      return 'ok';
    } catch (e) {
      // O2 (fix round D1-1.0.2): the S8 distinction, same as
      // claimUsernameBundle — only a UNIQUE-constraint failure
      // (a lost icon-claim race) means 'taken'; any other D1 error
      // must surface as a 500 via the caller's isStoreError catch,
      // not masquerade as a 409.
      const msg = e instanceof Error ? e.message : String(e);
      if (/UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(msg)) {
        return 'taken';
      }
      throw e;
    }
  }
  async releaseIconClaim(roomId: string, memberId: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM icon_claims WHERE room_id = ? AND member_id = ?')
      .bind(roomId, memberId)
      .run();
  }

  // --- presence -----------------------------------------------------------------------
  async listPresence(roomId: string, sinceMs: number): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare(
        'SELECT * FROM presence WHERE room_id = ? AND last_seen >= ? ORDER BY last_seen ASC'
      )
      .bind(roomId, sinceMs)
      .all<Record<string, unknown>>();
    return results.map((r) => ({
      id: r.member_id as string,
      data: {
        memberId: r.member_id,
        uid: r.uid,
        name: r.name,
        roomCode: r.room_code,
        lastSeen: msToDate(r.last_seen as number),
        ...(r.rank ? { rank: r.rank } : {}),
        ...(r.is_creator === 1 ? { isCreator: true } : {}),
        ...(r.is_online === 1 ? { isOnline: true } : { isOnline: false }),
        ...(r.avatar_type ? { avatarType: r.avatar_type } : {}),
        ...(r.avatar_icon ? { avatarIcon: r.avatar_icon } : {}),
        ...(r.avatar_url ? { avatarUrl: r.avatar_url } : {}),
        // SPEC-TYPING-1.0.0 §3.2: typing_until rides the presence row;
        // 0 = not typing, so the field is omitted (like the other
        // optional presence fields) and presenceRecord stays
        // byte-identical for rows with no typing.
        ...(r.typing_until
          ? { typingUntil: msToDate(r.typing_until as number) }
          : {}),
      },
    }));
  }
  async upsertPresence(
    roomId: string,
    memberId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await insertOrReplace(this.db, 'presence', [
      ['room_id', roomId],
      ['member_id', memberId],
      ['uid', str(data.uid) ?? ''],
      ['name', str(data.name) ?? ''],
      ['rank', str(data.rank)],
      ['is_creator', bool01(data.isCreator)],
      ['is_online', bool01(data.isOnline)],
      ['avatar_type', str(data.avatarType)],
      ['avatar_icon', str(data.avatarIcon)],
      ['avatar_url', str(data.avatarUrl)],
      ['room_code', str(data.roomCode) ?? ''],
      ['last_seen', toMs(data.lastSeen) ?? 0],
      // SPEC-TYPING-1.0.0 §3.2: the caller always resolves typingUntil
      // explicitly (postRoomPresence carries the stored value forward
      // when the beat carries no isTyping), so an absent value here
      // means "not typing" — never a silent wipe of a live beat.
      ['typing_until', toMs(data.typingUntil) ?? 0],
    ]);
  }

  // --- bot tokens --------------------------------------------------------------------------
  async getBotTokenByHash(hash: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM bot_tokens WHERE token_hash = ?')
      .bind(hash)
      .first<Record<string, unknown>>();
    return row ? botTokenDoc(row) : null;
  }
  async listUserBotTokens(uid: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM user_bot_tokens WHERE uid = ? ORDER BY created_at DESC')
      .bind(uid)
      .all<Record<string, unknown>>();
    return results.map(userBotTokenDoc);
  }
  async getUserBotToken(uid: string, tokenId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM user_bot_tokens WHERE uid = ? AND token_id = ?')
      .bind(uid, tokenId)
      .first<Record<string, unknown>>();
    return row ? userBotTokenDoc(row) : null;
  }
  async createBotTokenPair(
    hash: string,
    hashData: Record<string, unknown>,
    tokenId: string,
    userData: Record<string, unknown>
  ): Promise<boolean> {
    // D10 — both rows in ONE batch(): a half-created token is impossible.
    try {
      await this.db.batch([
        this.db
          .prepare(
            'INSERT INTO bot_tokens (token_hash, token_id, uid, rooms, revoked, created_at, last_used_at, created_by, created_via) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            hash,
            tokenId,
            str(hashData.uid) ?? '',
            jsonStringify(hashData.rooms),
            bool01(hashData.revoked),
            toMs(hashData.createdAt) ?? 0,
            toMs(hashData.lastUsedAt),
            str(hashData.createdBy),
            str(hashData.createdVia)
          ),
        this.db
          .prepare(
            'INSERT INTO user_bot_tokens (token_id, uid, name, rooms, token_hash, created_at, last_used_at, revoked, created_by, created_via) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            tokenId,
            str(hashData.uid) ?? '',
            str(userData.name) ?? '',
            jsonStringify(userData.rooms),
            hash,
            toMs(userData.createdAt) ?? 0,
            toMs(userData.lastUsedAt),
            bool01(userData.revoked),
            str(userData.createdBy),
            str(userData.createdVia)
          ),
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async revokeBotToken(
    uid: string,
    tokenId: string
  ): Promise<'ok' | 'not-found' | 'failed'> {
    const userDoc = await this.getUserBotToken(uid, tokenId);
    if (!userDoc) return 'not-found';
    const hash = typeof userDoc.data.tokenHash === 'string' ? userDoc.data.tokenHash : null;
    try {
      const stmts = [
        this.db
          .prepare('UPDATE user_bot_tokens SET revoked = 1 WHERE uid = ? AND token_id = ?')
          .bind(uid, tokenId),
      ];
      if (hash) {
        stmts.push(
          this.db
            .prepare('UPDATE bot_tokens SET revoked = 1 WHERE token_hash = ?')
            .bind(hash)
        );
      }
      await this.db.batch(stmts);
      return 'ok';
    } catch {
      return 'failed';
    }
  }
  async touchBotTokenLastUsed(hash: string, at: Date): Promise<void> {
    await this.db
      .prepare('UPDATE bot_tokens SET last_used_at = ? WHERE token_hash = ?')
      .bind(at.getTime(), hash)
      .run();
  }

  // --- webhooks --------------------------------------------------------------------------------
  async listUserWebhooks(uid: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM webhooks WHERE uid = ? ORDER BY created_at DESC')
      .bind(uid)
      .all<Record<string, unknown>>();
    return results.map(webhookDoc);
  }
  async getUserWebhook(uid: string, webhookId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM webhooks WHERE uid = ? AND webhook_id = ?')
      .bind(uid, webhookId)
      .first<Record<string, unknown>>();
    return row ? webhookDoc(row) : null;
  }
  async getWebhookSecret(webhookId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM webhook_secrets WHERE webhook_id = ?')
      .bind(webhookId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: row.webhook_id as string,
      data: {
        ownerUid: row.owner_uid,
        secret: row.secret,
        secretHash: row.secret_hash,
        createdAt: msToDate(row.created_at as number),
      },
    };
  }
  async createWebhookPair(
    uid: string,
    webhookId: string,
    hookData: Record<string, unknown>,
    secretData: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await this.db.batch([
        this.db
          .prepare(
            'INSERT INTO webhooks (webhook_id, uid, url, rooms, name, enabled, status, consecutive_failures, last_delivered_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            webhookId,
            uid,
            str(hookData.url) ?? '',
            jsonStringify(hookData.rooms),
            str(hookData.name) ?? '',
            bool01(hookData.enabled !== false),
            str(hookData.status) ?? 'active',
            int(hookData.consecutiveFailures) ?? 0,
            toMs(hookData.lastDeliveredAt),
            toMs(hookData.createdAt) ?? 0
          ),
        this.db
          .prepare(
            'INSERT INTO webhook_secrets (webhook_id, owner_uid, secret, secret_hash, created_at) VALUES (?, ?, ?, ?, ?)'
          )
          .bind(
            webhookId,
            str(secretData.ownerUid) ?? uid,
            str(secretData.secret) ?? '',
            str(secretData.secretHash) ?? '',
            toMs(secretData.createdAt) ?? 0
          ),
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async deleteWebhookPair(uid: string, webhookId: string): Promise<boolean> {
    try {
      await this.db.batch([
        this.db
          .prepare('DELETE FROM webhooks WHERE uid = ? AND webhook_id = ?')
          .bind(uid, webhookId),
        this.db
          .prepare('DELETE FROM webhook_secrets WHERE webhook_id = ?')
          .bind(webhookId),
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async patchWebhook(
    uid: string,
    webhookId: string,
    patch: Record<string, unknown>
  ): Promise<boolean> {
    const map: Record<string, [string, D1Value]> = {
      url: ['url', str(patch.url)],
      rooms: ['rooms', patch.rooms === undefined ? null : JSON.stringify(patch.rooms)],
      name: ['name', str(patch.name)],
      enabled: ['enabled', bool01(patch.enabled)],
      status: ['status', str(patch.status)],
      consecutiveFailures: ['consecutive_failures', int(patch.consecutiveFailures)],
      lastDeliveredAt: ['last_delivered_at', toMs(patch.lastDeliveredAt)],
    };
    const set: Array<[string, D1Value]> = [];
    for (const key of Object.keys(patch)) {
      if (map[key]) set.push(map[key]);
    }
    return updateRow(this.db, 'webhooks', set, 'uid = ? AND webhook_id = ?', [
      uid,
      webhookId,
    ]);
  }

  // --- developer logs ------------------------------------------------------------------------------
  async createDeveloperLog(
    logId: string,
    entry: Record<string, unknown>
  ): Promise<void> {
    // D20 — canonical shape: dev-token audits carry targetUid /
    // targetUsername / createdAt; map them at write time.
    const targetType = str(entry.targetType) ?? 'user';
    const targetId =
      str(entry.targetId) ?? str(entry.targetUid) ?? '';
    const targetLabel =
      str(entry.targetLabel) ?? str(entry.targetUsername) ?? '';
    const ts = toMs(entry.ts ?? entry.createdAt) ?? 0;
    const details =
      typeof entry.details === 'string'
        ? entry.details
        : entry.tokenId || entry.rooms
          ? JSON.stringify({
              ...(entry.tokenId ? { tokenId: entry.tokenId } : {}),
              ...(entry.rooms ? { rooms: entry.rooms } : {}),
            })
          : null;
    await insertOrReplace(this.db, 'developer_logs', [
      ['log_id', logId],
      ['developer_uid', str(entry.developerUid) ?? ''],
      ['developer_username', str(entry.developerUsername) ?? ''],
      ['action', str(entry.action) ?? ''],
      ['target_type', targetType],
      ['target_id', targetId],
      ['target_label', targetLabel],
      ['details', details],
      ['ts', ts],
    ]);
  }
  async listDeveloperLogs(limit: number, cursor?: string): Promise<FirestoreDoc[]> {
    const page = decodePageCursor(cursor ?? '');
    let results: Record<string, unknown>[];
    if (page) {
      ({ results } = await this.db
        .prepare(
          'SELECT * FROM developer_logs WHERE (ts < ? OR (ts = ? AND log_id < ?)) ORDER BY ts DESC, log_id DESC LIMIT ?'
        )
        .bind(page.t, page.t, page.id, limit)
        .all<Record<string, unknown>>());
    } else {
      ({ results } = await this.db
        .prepare('SELECT * FROM developer_logs ORDER BY ts DESC, log_id DESC LIMIT ?')
        .bind(limit)
        .all<Record<string, unknown>>());
    }
    return results.map((r) => ({
      id: r.log_id as string,
      data: {
        developerUid: r.developer_uid,
        developerUsername: r.developer_username,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        targetLabel: r.target_label,
        ts: msToDate(r.ts as number),
        ...(r.details ? { details: r.details } : {}),
      },
    }));
  }


  // --- multi-row bundles: ONE batch() each (SPEC §6.3, D10) --------------
  async createRoomBundle(
    roomId: string,
    roomData: Record<string, unknown>,
    memberId: string,
    memberData: Record<string, unknown>,
    userRoomData: Record<string, unknown>,
    historyId: string,
    historyData: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await this.db.batch([
        this.db
          .prepare(
            'INSERT INTO rooms (room_id, name, description, code, creator_token, creator_uid, ranks, proof_id, members_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            roomId,
            str(roomData.name) ?? '',
            str(roomData.description),
            str(roomData.code),
            str(roomData.creatorToken),
            str(roomData.creatorUid),
            roomData.ranks === undefined ? null : JSON.stringify(roomData.ranks),
            str(roomData.proofId),
            0,
            toMs(roomData.createdAt) ?? 0,
            toMs(roomData.updatedAt)
          ),
        memberInsertStmt(this.db, roomId, memberId, memberData),
        this.db
          .prepare(
            'INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, creator_token, member_id, request_id, member_name, rank, last_read_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            str(roomData.creatorUid) ?? '',
            roomId,
            str(userRoomData.roomName) ?? '',
            str(userRoomData.role) ?? 'creator',
            str(userRoomData.roomCode) ?? '',
            str(userRoomData.creatorToken),
            str(userRoomData.memberId),
            str(userRoomData.requestId),
            str(userRoomData.memberName) ?? '',
            str(userRoomData.rank),
            toMs(userRoomData.lastReadAt),
            toMs(userRoomData.updatedAt) ?? 0
          ),
        this.db
          .prepare(
            'INSERT INTO member_history (history_id, room_id, member_id, member_name, event_type, rank, previous_rank, room_code, proof_id, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            historyId,
            roomId,
            str(historyData.memberId) ?? '',
            str(historyData.memberName) ?? '',
            str(historyData.eventType) ?? 'joined',
            str(historyData.rank),
            str(historyData.previousRank),
            str(historyData.roomCode) ?? '',
            str(historyData.proofId) ?? '',
            toMs(historyData.ts) ?? 0
          ),
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async createJoinRequestBundle(
    roomId: string,
    requestId: string,
    requestData: Record<string, unknown>,
    uid: string,
    userRoomData: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await this.db.batch([
        joinRequestInsertStmt(this.db, roomId, requestId, requestData),
        this.db
          .prepare(
            'INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, creator_token, member_id, request_id, member_name, rank, last_read_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid, room_id) DO UPDATE SET role = excluded.role, request_id = excluded.request_id, member_name = excluded.member_name, updated_at = excluded.updated_at'
          )
          .bind(
            uid,
            roomId,
            str(userRoomData.roomName) ?? '',
            str(userRoomData.role) ?? 'pending',
            str(userRoomData.roomCode) ?? '',
            str(userRoomData.creatorToken),
            str(userRoomData.memberId),
            str(userRoomData.requestId),
            str(userRoomData.memberName) ?? '',
            str(userRoomData.rank),
            toMs(userRoomData.lastReadAt),
            toMs(userRoomData.updatedAt) ?? 0
          ),
      ]);
      return true;
    } catch {
      return false;
    }
  }
  // SPEC-JOINCODE-1.0.0 §5 (D3): one db.batch() — insert the approved
  // member + upsert user_rooms to 'member' (clearing request_id) +
  // joined history row + delete any pending request for the same uid +
  // bump members_version. No decision row, no creator proof (D4).
  async joinDirectlyBundle(
    roomId: string,
    memberId: string,
    memberData: Record<string, unknown>,
    uid: string,
    userRoomData: Record<string, unknown>,
    historyId: string,
    historyData: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await this.db.batch([
        memberInsertStmt(this.db, roomId, memberId, memberData),
        this.db
          .prepare(
            'INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, creator_token, member_id, request_id, member_name, rank, last_read_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid, room_id) DO UPDATE SET role = excluded.role, member_id = excluded.member_id, request_id = excluded.request_id, member_name = excluded.member_name, updated_at = excluded.updated_at'
          )
          .bind(
            uid,
            roomId,
            str(userRoomData.roomName) ?? '',
            str(userRoomData.role) ?? 'member',
            str(userRoomData.roomCode) ?? '',
            str(userRoomData.creatorToken),
            str(userRoomData.memberId),
            str(userRoomData.requestId),
            str(userRoomData.memberName) ?? '',
            str(userRoomData.rank),
            toMs(userRoomData.lastReadAt),
            toMs(userRoomData.updatedAt) ?? 0
          ),
        this.db
          .prepare(
            'INSERT INTO member_history (history_id, room_id, member_id, member_name, event_type, rank, previous_rank, room_code, proof_id, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            historyId,
            roomId,
            str(historyData.memberId) ?? '',
            str(historyData.memberName) ?? '',
            str(historyData.eventType) ?? 'joined',
            str(historyData.rank),
            str(historyData.previousRank),
            str(historyData.roomCode) ?? '',
            str(historyData.proofId) ?? '',
            toMs(historyData.ts) ?? 0
          ),
        this.db
          .prepare('DELETE FROM join_requests WHERE room_id = ? AND uid = ?')
          .bind(roomId, uid),
        this.db
          .prepare('UPDATE rooms SET members_version = members_version + 1 WHERE room_id = ?')
          .bind(roomId),
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async approveJoinBundle(
    roomId: string,
    requestId: string,
    memberId: string,
    memberData: Record<string, unknown>,
    uid: string,
    userRoomData: Record<string, unknown>,
    decisionData: Record<string, unknown>,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    try {
      const stmts = [
        memberInsertStmt(this.db, roomId, memberId, memberData),
      ];
      // A uid-less (legacy) request binds no user_rooms pointer — the
      // member row stays unclaimed, exactly as the Firestore flow.
      if (uid) {
        stmts.push(
          this.db
            .prepare(
              'INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, creator_token, member_id, request_id, member_name, rank, last_read_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid, room_id) DO UPDATE SET role = excluded.role, member_id = excluded.member_id, request_id = excluded.request_id, member_name = excluded.member_name, updated_at = excluded.updated_at'
            )
            .bind(
              uid,
              roomId,
              str(userRoomData.roomName) ?? '',
              str(userRoomData.role) ?? 'member',
              str(userRoomData.roomCode) ?? '',
              str(userRoomData.creatorToken),
              str(userRoomData.memberId),
              str(userRoomData.requestId),
              str(userRoomData.memberName) ?? '',
              str(userRoomData.rank),
              toMs(userRoomData.lastReadAt),
              toMs(userRoomData.updatedAt) ?? 0
            )
        );
      }
      stmts.push(
        this.db
          .prepare(
            'INSERT INTO decisions (request_id, room_id, member_id, name, status, uid, proof_id, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            requestId,
            roomId,
            str(decisionData.memberId),
            str(decisionData.name) ?? '',
            str(decisionData.status) ?? 'approved',
            str(decisionData.uid) ?? '',
            str(decisionData.proofId) ?? '',
            toMs(decisionData.ts) ?? 0
          ),
        this.db
          .prepare(
            'INSERT INTO member_history (history_id, room_id, member_id, member_name, event_type, rank, previous_rank, room_code, proof_id, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            historyId,
            roomId,
            str(historyData.memberId) ?? '',
            str(historyData.memberName) ?? '',
            str(historyData.eventType) ?? 'joined',
            str(historyData.rank),
            str(historyData.previousRank),
            str(historyData.roomCode) ?? '',
            str(historyData.proofId) ?? '',
            toMs(historyData.ts) ?? 0
          ),
        this.db
          .prepare('DELETE FROM join_requests WHERE room_id = ? AND request_id = ?')
          .bind(roomId, requestId),
        this.db
          .prepare(
            'INSERT INTO creator_proofs (proof_id, room_id, creator_token, action, target_id, ts) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(
            proofId,
            roomId,
            str(proofData.creatorToken) ?? '',
            str(proofData.action) ?? '',
            str(proofData.targetId) ?? '',
            toMs(proofData.ts) ?? 0
          ),
        this.db
          .prepare('UPDATE rooms SET members_version = members_version + 1 WHERE room_id = ?')
          .bind(roomId),
      );
      await this.db.batch(stmts);
      return true;
    } catch {
      return false;
    }
  }
  async rejectJoinBundle(
    roomId: string,
    requestId: string,
    decisionData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    try {
      const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
      const rejectUid = str(decisionData.uid);
      if (rejectUid) {
        stmts.push(
          this.db
            .prepare("UPDATE user_rooms SET role = 'rejected' WHERE uid = ? AND room_id = ?")
            .bind(rejectUid, roomId)
        );
      }
      stmts.push(
        this.db
          .prepare(
            'INSERT INTO decisions (request_id, room_id, member_id, name, status, uid, proof_id, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            requestId,
            roomId,
            str(decisionData.memberId),
            str(decisionData.name) ?? '',
            str(decisionData.status) ?? 'rejected',
            str(decisionData.uid) ?? '',
            str(decisionData.proofId) ?? '',
            toMs(decisionData.ts) ?? 0
          ),
        this.db
          .prepare('DELETE FROM join_requests WHERE room_id = ? AND request_id = ?')
          .bind(roomId, requestId),
        this.db
          .prepare(
            'INSERT INTO creator_proofs (proof_id, room_id, creator_token, action, target_id, ts) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(
            proofId,
            roomId,
            str(proofData.creatorToken) ?? '',
            str(proofData.action) ?? '',
            str(proofData.targetId) ?? '',
            toMs(proofData.ts) ?? 0
          ),
        this.db
          .prepare('UPDATE rooms SET members_version = members_version + 1 WHERE room_id = ?')
          .bind(roomId),
      );
      await this.db.batch(stmts);
      return true;
    } catch {
      return false;
    }
  }
  async removeMemberBundle(
    roomId: string,
    memberId: string,
    uid: string | null,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    try {
      const stmts = [
        this.db
          .prepare(
            'UPDATE room_members SET status = ? WHERE room_id = ? AND member_id = ?'
          )
          .bind('removed', roomId, memberId),
        this.db
          .prepare(
            'INSERT INTO member_history (history_id, room_id, member_id, member_name, event_type, rank, previous_rank, room_code, proof_id, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            historyId,
            roomId,
            str(historyData.memberId) ?? '',
            str(historyData.memberName) ?? '',
            str(historyData.eventType) ?? 'removed',
            str(historyData.rank),
            str(historyData.previousRank),
            str(historyData.roomCode) ?? '',
            str(historyData.proofId) ?? '',
            toMs(historyData.ts) ?? 0
          ),
        this.db
          .prepare(
            'INSERT INTO creator_proofs (proof_id, room_id, creator_token, action, target_id, ts) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(
            proofId,
            roomId,
            str(proofData.creatorToken) ?? '',
            str(proofData.action) ?? '',
            str(proofData.targetId) ?? '',
            toMs(proofData.ts) ?? 0
          ),
        this.db
          .prepare('UPDATE rooms SET members_version = members_version + 1 WHERE room_id = ?')
          .bind(roomId),
        // A removed member's icon claim must not strand: the icon
        // returns to the free pool (the old Firestore stale-claim rule).
        this.db
          .prepare('DELETE FROM icon_claims WHERE room_id = ? AND member_id = ?')
          .bind(roomId, memberId),
      ];
      if (uid) {
        stmts.splice(
          1,
          0,
          this.db
            .prepare("UPDATE user_rooms SET role = 'removed' WHERE uid = ? AND room_id = ?")
            .bind(uid, roomId)
        );
      }
      await this.db.batch(stmts);
      return true;
    } catch {
      return false;
    }
  }
  // SPEC-LAUNCH-ITEM2 — one status-change bundle for ban/unban (and
  // the shape removeMemberBundle already has): member status + history
  // event + creator proof + members_version bump + pointer role.
  // Ban releases the icon claim (the member leaves); unban does not
  // touch claims (the claim was already released by the ban).
  private async memberStatusBundle(
    status: string,
    role: string,
    defaultEvent: string,
    releaseIcon: boolean,
    roomId: string,
    memberId: string,
    uid: string | null,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    try {
      const stmts = [
        this.db
          .prepare(
            'UPDATE room_members SET status = ? WHERE room_id = ? AND member_id = ?'
          )
          .bind(status, roomId, memberId),
        this.db
          .prepare(
            'INSERT INTO member_history (history_id, room_id, member_id, member_name, event_type, rank, previous_rank, room_code, proof_id, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            historyId,
            roomId,
            str(historyData.memberId) ?? '',
            str(historyData.memberName) ?? '',
            str(historyData.eventType) ?? defaultEvent,
            str(historyData.rank),
            str(historyData.previousRank),
            str(historyData.roomCode) ?? '',
            str(historyData.proofId) ?? '',
            toMs(historyData.ts) ?? 0
          ),
        this.db
          .prepare(
            'INSERT INTO creator_proofs (proof_id, room_id, creator_token, action, target_id, ts) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(
            proofId,
            roomId,
            str(proofData.creatorToken) ?? '',
            str(proofData.action) ?? '',
            str(proofData.targetId) ?? '',
            toMs(proofData.ts) ?? 0
          ),
        this.db
          .prepare('UPDATE rooms SET members_version = members_version + 1 WHERE room_id = ?')
          .bind(roomId),
      ];
      if (releaseIcon) {
        stmts.push(
          this.db
            .prepare('DELETE FROM icon_claims WHERE room_id = ? AND member_id = ?')
            .bind(roomId, memberId)
        );
      }
      if (uid) {
        stmts.splice(
          1,
          0,
          this.db
            .prepare('UPDATE user_rooms SET role = ? WHERE uid = ? AND room_id = ?')
            .bind(role, uid, roomId)
        );
      }
      await this.db.batch(stmts);
      return true;
    } catch {
      return false;
    }
  }
  async banMemberBundle(
    roomId: string,
    memberId: string,
    uid: string | null,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    return this.memberStatusBundle(
      'banned', 'removed', 'banned', true,
      roomId, memberId, uid, historyId, historyData, proofId, proofData
    );
  }
  async unbanMemberBundle(
    roomId: string,
    memberId: string,
    uid: string | null,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    return this.memberStatusBundle(
      'approved', 'member', 'unbanned', false,
      roomId, memberId, uid, historyId, historyData, proofId, proofData
    );
  }
  async createReport(
    roomId: string,
    reportId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    try {
      await insertOrReplace(this.db, 'room_reports', [
        ['report_id', reportId],
        ['room_id', roomId],
        ['message_id', str(data.messageId) ?? ''],
        ['reporter_uid', str(data.reporterUid) ?? ''],
        ['reporter_name', str(data.reporterName) ?? ''],
        ['reason', str(data.reason) ?? ''],
        ['details', str(data.details)],
        ['created_at', toMs(data.createdAt) ?? 0],
      ]);
      return true;
    } catch {
      return false;
    }
  }
  async listReports(roomId: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM room_reports WHERE room_id = ? ORDER BY created_at ASC')
      .bind(roomId)
      .all<Record<string, unknown>>();
    return results.map(reportDoc);
  }
  // Room tasks (0015). INSERT OR IGNORE on the task_id PK + the
  // UNIQUE(room_id, message_id, assignee_uid) index makes creation
  // idempotent: a retried post-write hook inserts nothing twice.
  async createRoomTask(
    roomId: string,
    taskId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    const res = await this.db
      .prepare(
        'INSERT OR IGNORE INTO room_tasks (task_id, room_id, message_id, source_uid, source_name, assignee_uid, assignee_name, text, status, created_at, done_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        taskId,
        roomId,
        str(data.messageId) ?? '',
        str(data.sourceUid) ?? '',
        str(data.sourceName) ?? '',
        str(data.assigneeUid) ?? '',
        str(data.assigneeName) ?? '',
        str(data.text) ?? '',
        data.status === 'done'
          ? 'done'
          : data.status === 'pending_review'
            ? 'pending_review'
            : 'pending',
        toMs(data.createdAt) ?? 0,
        toMs(data.doneAt),
        toMs(data.updatedAt) ?? toMs(data.createdAt) ?? 0
      )
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
  async listRoomTasks(roomId: string, limit: number): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM room_tasks WHERE room_id = ? ORDER BY created_at DESC, task_id DESC LIMIT ?')
      .bind(roomId, limit)
      .all<Record<string, unknown>>();
    return results.map(taskDoc);
  }
  async getRoomTask(roomId: string, taskId: string): Promise<FirestoreDoc | null> {
    const row = await this.db
      .prepare('SELECT * FROM room_tasks WHERE room_id = ? AND task_id = ?')
      .bind(roomId, taskId)
      .first<Record<string, unknown>>();
    return row ? taskDoc(row) : null;
  }
  async patchRoomTask(
    roomId: string,
    taskId: string,
    patch: Record<string, unknown>
  ): Promise<boolean> {
    const map: Record<string, [string, D1Value]> = {
      status: [
        'status',
        patch.status === 'done'
          ? 'done'
          : patch.status === 'pending_review'
            ? 'pending_review'
            : 'pending',
      ],
      doneAt: ['done_at', toMs(patch.doneAt)],
      text: ['text', str(patch.text)],
      reviewRequestedAt: ['review_requested_at', toMs(patch.reviewRequestedAt)],
      reviewedAt: ['reviewed_at', toMs(patch.reviewedAt)],
      updatedAt: ['updated_at', toMs(patch.updatedAt)],
    };
    const set: Array<[string, D1Value]> = [];
    for (const key of Object.keys(patch)) {
      if (map[key]) set.push(map[key]);
    }
    return updateRow(this.db, 'room_tasks', set, 'room_id = ? AND task_id = ?', [roomId, taskId]);
  }
  async countPendingRoomTasks(roomId: string, assigneeUid: string): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM room_tasks WHERE room_id = ? AND assignee_uid = ? AND status = 'pending'")
      .bind(roomId, assigneeUid)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }
  async updateRoomSettingsBundle(
    roomId: string,
    roomPatch: Record<string, unknown>,
    newName: string | null,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    try {
      const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
      const set: Array<[string, D1Value]> = [];
      const map: Record<string, [string, D1Value]> = {
        name: ['name', str(roomPatch.name)],
        description: ['description', str(roomPatch.description)],
        code: ['code', str(roomPatch.code)],
        ranks: ['ranks', roomPatch.ranks === undefined ? null : JSON.stringify(roomPatch.ranks)],
        chatMode: ['chat_mode', roomPatch.chatMode === 'vip' ? 'vip' : 'normal'],
        vipSpeakers: ['vip_speakers', roomPatch.vipSpeakers === undefined ? null : JSON.stringify(roomPatch.vipSpeakers)],
        vipUntil: ['vip_until', int(roomPatch.vipUntil)],
        taskSourceUid: ['task_source_uid', str(roomPatch.taskSourceUid)],
        dailyBudget: ['daily_budget', int(roomPatch.dailyBudget)],
        memberMessageLimits: ['member_message_limits', roomPatch.memberMessageLimits === undefined ? null : JSON.stringify(roomPatch.memberMessageLimits)],
        memberLimitExemptUids: ['member_limit_exempt_uids', roomPatch.memberLimitExemptUids === undefined ? null : JSON.stringify(roomPatch.memberLimitExemptUids)],
        updatedAt: ['updated_at', toMs(roomPatch.updatedAt)],
      };
      for (const key of Object.keys(roomPatch)) {
        if (map[key]) set.push(map[key]);
      }
      if (set.length > 0) {
        const clause = set.map(([c]) => `${c} = ?`).join(', ');
        stmts.push(
          this.db
            .prepare(`UPDATE rooms SET ${clause}, members_version = members_version + 1 WHERE room_id = ?`)
            .bind(...set.map(([, v]) => v), roomId)
        );
      }
      if (newName !== null) {
        stmts.push(
          this.db
            .prepare('UPDATE user_rooms SET room_name = ? WHERE room_id = ?')
            .bind(newName, roomId)
        );
      }
      // A code change must reach every member's pointer row, or the
      // members' synced entries go stale and lock them out (the old
      // client synced each entry by hand; the server owns it now).
      if (typeof roomPatch.code === 'string') {
        stmts.push(
          this.db
            .prepare('UPDATE user_rooms SET room_code = ? WHERE room_id = ?')
            .bind(roomPatch.code, roomId)
        );
      }
      stmts.push(
        this.db
          .prepare(
            'INSERT INTO creator_proofs (proof_id, room_id, creator_token, action, target_id, ts) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(
            proofId,
            roomId,
            str(proofData.creatorToken) ?? '',
            str(proofData.action) ?? '',
            str(proofData.targetId) ?? '',
            toMs(proofData.ts) ?? 0
          )
      );
      await this.db.batch(stmts);
      return true;
    } catch {
      return false;
    }
  }

  // --- developer room delete ---------------------------------------------------------------------------
  async deleteRoomCascade(roomId: string): Promise<DeleteRoomCounts> {
    const counts: DeleteRoomCounts = {
      messages: 0,
      members: 0,
      joinRequests: 0,
      decisions: 0,
      memberHistory: 0,
      creatorProofs: 0,
      presence: 0,
      userRooms: 0,
      reports: 0,
    };
    const tables: Array<[keyof DeleteRoomCounts, string]> = [
      ['messages', 'room_messages'],
      ['members', 'room_members'],
      ['joinRequests', 'join_requests'],
      ['decisions', 'decisions'],
      ['memberHistory', 'member_history'],
      ['creatorProofs', 'creator_proofs'],
      ['presence', 'presence'],
      ['userRooms', 'user_rooms'],
      ['reports', 'room_reports'],
    ];
    for (const [key, table] of tables) {
      const row = await this.db
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE room_id = ?`)
        .bind(roomId)
        .first<{ n: number }>();
      counts[key] = row?.n ?? 0;
    }
    await this.db.batch([
      this.db.prepare('DELETE FROM room_messages WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM room_members WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM join_requests WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM decisions WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM member_history WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM creator_proofs WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM presence WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM icon_claims WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM user_rooms WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM room_reports WHERE room_id = ?').bind(roomId),
      this.db.prepare('DELETE FROM rooms WHERE room_id = ?').bind(roomId),
    ]);
    // Room tasks die with the room (0015); guarded so a pre-migration
    // DB (partial-schema tests) never fails the cascade.
    try {
      await this.db.prepare('DELETE FROM room_tasks WHERE room_id = ?').bind(roomId).run();
    } catch { /* pre-0015 schema: no tasks table */ }
    return counts;
  }

  // --- developer user delete (SPEC-DELUSER-1.0.0 §4) -----------------------------------------------
  async listRoomsByCreatorUid(uid: string): Promise<FirestoreDoc[]> {
    const { results } = await this.db
      .prepare(
        'SELECT * FROM rooms WHERE creator_uid = ? ORDER BY created_at DESC, room_id DESC'
      )
      .bind(uid)
      .all<Record<string, unknown>>();
    return results.map(roomDoc);
  }

  async deleteUserCascade(uid: string): Promise<DeleteUserCounts> {
    const counts: DeleteUserCounts = {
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
    };
    const user = await this.getUser(uid);
    counts.users = user ? 1 : 0;
    // The claim hash comes from the stored username_lower — never from
    // a caller-supplied name. Without a users row the hash is unknown,
    // so an orphan claim (سند era) is deliberately left alone (§10).
    let claimHash: string | null = null;
    if (
      user &&
      typeof user.data.usernameLower === 'string' &&
      user.data.usernameLower
    ) {
      claimHash = await sha256Hex(user.data.usernameLower);
      const claim = await this.getUsernameClaim(claimHash);
      counts.usernames = claim ? 1 : 0;
    }
    const counted: Array<[keyof DeleteUserCounts, string, string]> = [
      ['userRooms', 'user_rooms', 'uid'],
      ['roomMembers', 'room_members', 'user_id'],
      ['presence', 'presence', 'uid'],
      ['iconClaims', 'icon_claims', 'user_id'],
      ['joinRequests', 'join_requests', 'uid'],
      ['botTokens', 'bot_tokens', 'uid'],
      ['userBotTokens', 'user_bot_tokens', 'uid'],
      ['webhooks', 'webhooks', 'uid'],
      // SPEC-DELUSER-ROOMS §B2 — the purge takes the user's messages
      // and decisions too («كأن لم يستخدم»).
      ['roomMessages', 'room_messages', 'sender_uid'],
      ['decisions', 'decisions', 'uid'],
      ['reports', 'room_reports', 'reporter_uid'],
      ['inboxRecords', 'inbox_records', 'agent_uid'],
    ];
    for (const [key, table, col] of counted) {
      const row = await this.db
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`)
        .bind(uid)
        .first<{ n: number }>();
      counts[key] = row?.n ?? 0;
    }
    // member_history has NO uid column — it is keyed by member_id, so
    // collect the user's member_ids BEFORE scope 4 deletes them, and
    // delete only that user's membership events.
    const memberIdRows = await this.db
      .prepare('SELECT member_id FROM room_members WHERE user_id = ?')
      .bind(uid)
      .all<Record<string, unknown>>();
    const memberIds = memberIdRows.results.map((r) => String(r.member_id));
    if (memberIds.length > 0) {
      const placeholders = memberIds.map(() => '?').join(', ');
      const mh = await this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM member_history WHERE member_id IN (${placeholders})`
        )
        .bind(...memberIds)
        .first<{ n: number }>();
      counts.memberHistory = mh?.n ?? 0;
    }
    const ws = await this.db
      .prepare(
        'SELECT COUNT(*) AS n FROM webhook_secrets WHERE webhook_id IN (SELECT webhook_id FROM webhooks WHERE uid = ?)'
      )
      .bind(uid)
      .first<{ n: number }>();
    counts.webhookSecrets = ws?.n ?? 0;
    // inbox_events / inbox_cursors are keyed by inbox_id, not uid —
    // count through the user's inbox_records (same subquery discipline
    // as webhook_secrets), before the batch deletes the records.
    for (const [key, table] of [
      ['inboxEvents', 'inbox_events'],
      ['inboxCursors', 'inbox_cursors'],
    ] as const) {
      const row = await this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM ${table} WHERE inbox_id IN (SELECT inbox_id FROM inbox_records WHERE agent_uid = ?)`
        )
        .bind(uid)
        .first<{ n: number }>();
      counts[key] = row?.n ?? 0;
    }
    await this.db.batch([
      this.db.prepare('DELETE FROM users WHERE uid = ?').bind(uid),
      ...(claimHash
        ? [
            this.db
              .prepare('DELETE FROM usernames WHERE username_hash = ?')
              .bind(claimHash),
          ]
        : []),
      this.db.prepare('DELETE FROM user_rooms WHERE uid = ?').bind(uid),
      this.db.prepare('DELETE FROM room_members WHERE user_id = ?').bind(uid),
      this.db.prepare('DELETE FROM presence WHERE uid = ?').bind(uid),
      this.db.prepare('DELETE FROM icon_claims WHERE user_id = ?').bind(uid),
      this.db.prepare('DELETE FROM join_requests WHERE uid = ?').bind(uid),
      this.db.prepare('DELETE FROM bot_tokens WHERE uid = ?').bind(uid),
      this.db.prepare('DELETE FROM user_bot_tokens WHERE uid = ?').bind(uid),
      this.db
        .prepare(
          'DELETE FROM webhook_secrets WHERE webhook_id IN (SELECT webhook_id FROM webhooks WHERE uid = ?)'
        )
        .bind(uid),
      this.db.prepare('DELETE FROM webhooks WHERE uid = ?').bind(uid),
      this.db.prepare('DELETE FROM room_messages WHERE sender_uid = ?').bind(uid),
      this.db.prepare('DELETE FROM decisions WHERE uid = ?').bind(uid),
      this.db.prepare('DELETE FROM room_reports WHERE reporter_uid = ?').bind(uid),
      // Inbox (Konan): events + cursors first (their subquery reads
      // inbox_records), then the records themselves — the read key
      // must not outlive the account.
      this.db
        .prepare(
          'DELETE FROM inbox_events WHERE inbox_id IN (SELECT inbox_id FROM inbox_records WHERE agent_uid = ?)'
        )
        .bind(uid),
      this.db
        .prepare(
          'DELETE FROM inbox_cursors WHERE inbox_id IN (SELECT inbox_id FROM inbox_records WHERE agent_uid = ?)'
        )
        .bind(uid),
      this.db.prepare('DELETE FROM inbox_records WHERE agent_uid = ?').bind(uid),
      // SPEC-NOTIF-1.1.0 §8 — a deleted account's devices stop
      // receiving push at once (subscriptions + settings + mutes).
      this.db.prepare('DELETE FROM push_subscriptions WHERE uid = ?').bind(uid),
      this.db.prepare('DELETE FROM push_settings WHERE uid = ?').bind(uid),
      this.db.prepare('DELETE FROM push_mutes WHERE uid = ?').bind(uid),
      ...(memberIds.length > 0
        ? [
            this.db
              .prepare(
                `DELETE FROM member_history WHERE member_id IN (${memberIds
                  .map(() => '?')
                  .join(', ')})`
              )
              .bind(...memberIds),
          ]
        : []),
    ]);
    // Room tasks (0015): the deleted user's tasks (assigned to or
    // sourced from them) die with the account, and no room keeps
    // pointing at them as task source. Guarded for pre-0015 schemas.
    try {
      await this.db.batch([
        this.db.prepare('DELETE FROM room_tasks WHERE assignee_uid = ? OR source_uid = ?').bind(uid, uid),
        this.db.prepare('UPDATE rooms SET task_source_uid = NULL WHERE task_source_uid = ?').bind(uid),
      ]);
    } catch { /* pre-0015 schema: no tasks table/column */ }
    return counts;
  }
}
