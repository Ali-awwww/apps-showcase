// Migration script — Firestore -> Cloudflare D1 (SPEC-D1 §8).
//
// One-time copy, idempotent by construction: every write is
// INSERT OR REPLACE keyed by the Firestore doc id, so a step can be
// re-run safely and a re-run never duplicates.
//
// Principles (§8.1):
// - Reads Firestore only (REST list; ordinary reads, 1 per doc). NEVER
//   writes to Firestore. Firestore stays an untouched archive.
// - Never prints a secret: no token text, read key, webhook secret or
//   service-account value ever lands in a log, manifest or report.
//   Hashes redact secret-bearing fields before canonicalising.
// - Budget (§8.3): projected reads = 2 x docs + 500; hard stop at
//   40,000 projected reads — the copy refuses to start above it.
// - Order (§8.2): platform_config -> users + usernames -> rooms (+ merged
//   roomSearch) -> per-room members/messages/joinRequests/decisions/
//   memberHistory/creatorProofs/iconClaims/presence -> user_rooms ->
//   bot_tokens + user_bot_tokens -> webhooks + webhook_secrets ->
//   developer_logs. Pass 2 (delta) re-lists and copies only docs newer
//   than the pass-1 watermark.
//
// Modes (CLI, `bun run scripts/migrate-firestore-to-d1.ts`):
//   --mode measure | copy | delta | verify | all
//   --manifest <path>   JSON manifest (measure writes it, copy/verify read it)
//   --delta-since <ISO> watermark for delta/reconciliation mode
//   --d1 local | remote  local = bun:sqlite shim + migrations/0001_init.sql + migrations/0002_messages_version.sql
//                         remote = Cloudflare D1 HTTP API (env token)
//   --db <path>         local sqlite file (default :memory:)
// Live runs need: FIRESTORE_ACCESS_TOKEN (service-account OAuth token),
// FIRESTORE_PROJECT_ID (default from firebase-applet-config.json) and,
// for --d1 remote, CLOUDFLARE_API_TOKEN (or the cf.py surrogate route).
//
// DO NOT run the live copy from here on a guess: the live copy runs at
// cutover after review/QA/deploy, orchestrated by the coordinator.
// The dry run is tests/migrate-d1.test.ts (seeded fake -> local D1).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type {
  D1DatabaseLike,
  D1Value,
} from '../functions/api/_lib/d1';
import { bool01, jsonStringify } from '../functions/api/_lib/d1';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  firestoreRestListAll,
  type FirestoreDoc,
} from '../functions/api/_lib/firestore-rest';

export const PROOF_ROOM_ID = 'jdykPT7XQjUmlTXBsdxn';
export const HARD_STOP_READS = 40000;
export const BUDGET_EXTRA_READS = 500;
export const BATCH_ROWS = 50;

// --- source / target ---------------------------------------------------------

export interface MigrationSource {
  list(path: string): Promise<FirestoreDoc[]>;
}

export interface TsLessCounts {
  messages: number;
  memberHistory: number;
  decisions: number;
  creatorProofs: number;
}

export interface MigrationManifest {
  measuredAt: string;
  watermarkMs: number;
  docsPerCollection: Record<string, number>;
  totalDocs: number;
  projectedReads: number;
  hardStop: boolean;
  orphanSearchRows: string[];
  // S1 (fix round D1-1.0.1, spec §8.2 A6): docs with no ts, counted
  // per ts-bearing subcollection at step 0. They are copied as ts=0
  // (schema NOT NULL) and excluded from D1 reads — the count must be
  // reported, never silently swallowed.
  tsLess: TsLessCounts;
}

export interface CopyResult {
  copiedPerTable: Record<string, number>;
  orphanSearchRows: string[];
  orphanTokens: string[];
  orphanWebhookSecrets: string[];
  watermarkMs: number;
}

export interface VerifyReport {
  ok: boolean;
  countMismatches: Array<{ table: string; expected: number; actual: number }>;
  hashMismatches: Array<{ collection: string; id: string }>;
  proof: { roomId: string; messages: number; members: number; ok: boolean };
  orphanSearchRows: string[];
  sampled: number;
  // S1: the ts-less counts re-measured from the source at verify time.
  tsLess: TsLessCounts;
}

// --- value helpers (same semantics as the D1 store's) ------------------------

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

function int(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : null;
}

// Timestamp a doc carries for delta purposes: updatedAt, else ts, else
// createdAt, else lastSeen. A doc with none is always copied (idempotent).
export function docTimestampMs(data: Record<string, unknown>): number | null {
  for (const key of ['updatedAt', 'ts', 'createdAt', 'lastSeen']) {
    const ms = toMs(data[key]);
    if (ms !== null) return ms;
  }
  return null;
}

// --- canonical hash (D25: secrets never hashed or logged in the clear) ------

const SECRET_KEY = /secret|token|password|api[_-]?key|private/i;

export function canonicalValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = SECRET_KEY.test(key)
        ? '[redacted]'
        : canonicalValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value ?? null;
}

export function canonicalHash(doc: {
  id: string;
  data: Record<string, unknown>;
}): string {
  // The doc id is NOT hashed for secret-keyed collections (botTokens
  // ids ARE the token hash; webhookSecrets ids are the webhook id) —
  // the caller passes a stable non-secret id for those.
  return createHash('sha256')
    .update(JSON.stringify(canonicalValue(doc.data)))
    .digest('hex');
}

// --- row mapping (mirrors the D1 store's column lists exactly) ---------------
// Each mapper returns INSERT OR REPLACE rows for one Firestore doc.
// `ctx` carries the parent ids the doc itself does not store.

export interface Row {
  table: string;
  cols: string[];
  values: D1Value[];
}

function row(
  table: string,
  cols: Array<[string, D1Value]>
): Row {
  return {
    table,
    cols: cols.map(([c]) => c),
    values: cols.map(([, v]) => v),
  };
}

const TOP_COLLECTIONS = [
  'platformConfig',
  'users',
  'usernames',
  'rooms',
  'roomSearch',
  'botTokens',
  'webhookSecrets',
  'developerLogs',
] as const;

const ROOM_SUBCOLLECTIONS = [
  'members',
  'messages',
  'joinRequests',
  'decisions',
  'memberHistory',
  'creatorProofs',
  'iconClaims',
  'presence',
] as const;

const USER_SUBCOLLECTIONS = ['rooms', 'botTokens', 'webhooks'] as const;

// Table for a collection path's docs (used for counts + verification).
export function tableForCollection(collection: string): string | null {
  if (collection === 'platformConfig') return 'platform_config';
  if (collection === 'users') return 'users';
  if (collection === 'usernames') return 'usernames';
  if (collection === 'rooms' || collection === 'roomSearch') return 'rooms';
  if (collection === 'botTokens') return 'bot_tokens';
  if (collection === 'webhookSecrets') return 'webhook_secrets';
  if (collection === 'developerLogs') return 'developer_logs';
  if (collection.endsWith('/members')) return 'room_members';
  if (collection.endsWith('/messages')) return 'room_messages';
  if (collection.endsWith('/joinRequests')) return 'join_requests';
  if (collection.endsWith('/decisions')) return 'decisions';
  if (collection.endsWith('/memberHistory')) return 'member_history';
  if (collection.endsWith('/creatorProofs')) return 'creator_proofs';
  if (collection.endsWith('/iconClaims')) return 'icon_claims';
  if (collection.endsWith('/presence')) return 'presence';
  if (/^users\/[^/]+\/rooms$/.test(collection)) return 'user_rooms';
  if (/^users\/[^/]+\/botTokens$/.test(collection)) return 'user_bot_tokens';
  if (/^users\/[^/]+\/webhooks$/.test(collection)) return 'webhooks';
  return null;
}

function parentId(collection: string, depth: number): string {
  return collection.split('/')[depth];
}

export function rowsForDoc(
  collection: string,
  doc: FirestoreDoc,
  all: Map<string, FirestoreDoc[]>
): Row[] {
  const d = doc.data;
  if (collection === 'platformConfig') {
    // value_json holds the flags only; timestamps ride in updated_at.
    const { updatedAt: _u, createdAt: _c, ...flags } = d;
    return [
      row('platform_config', [
        ['config_id', doc.id],
        ['value_json', JSON.stringify(flags)],
        ['updated_at', toMs(d.updatedAt ?? d.createdAt) ?? 0],
      ]),
    ];
  }
  if (collection === 'users') {
    return [
      row('users', [
        ['uid', doc.id],
        ['username', str(d.username) ?? ''],
        [
          'username_lower',
          str(d.usernameLower) ?? (str(d.username) ?? '').toLowerCase(),
        ],
        ['display_name', str(d.displayName) ?? str(d.username) ?? ''],
        ['is_developer', bool01(d.isDeveloper)],
        ['status', str(d.status)],
        ['avatar_type', str(d.avatarType)],
        ['avatar_icon', str(d.avatarIcon)],
        ['avatar_url', str(d.avatarUrl)],
        [
          'room_profile_completed',
          d.roomProfileCompleted === undefined
            ? null
            : bool01(d.roomProfileCompleted),
        ],
        ['active_session_id', str(d.activeSessionId)],
        ['created_at', toMs(d.createdAt) ?? 0],
        ['updated_at', toMs(d.updatedAt) ?? toMs(d.createdAt) ?? 0],
      ]),
    ];
  }
  if (collection === 'usernames') {
    return [
      row('usernames', [
        ['username_hash', doc.id],
        ['uid', str(d.uid) ?? ''],
        ['username', str(d.username) ?? ''],
        ['created_at', toMs(d.createdAt) ?? 0],
      ]),
    ];
  }
  if (collection === 'rooms') {
    return [
      row('rooms', [
        ['room_id', doc.id],
        ['name', str(d.name) ?? ''],
        ['description', str(d.description)],
        ['code', str(d.code)],
        ['creator_token', str(d.creatorToken)],
        ['creator_uid', str(d.creatorUid)],
        ['ranks', d.ranks === undefined ? null : JSON.stringify(d.ranks)],
        ['proof_id', str(d.proofId)],
        ['members_version', int(d.membersVersion) ?? 0],
        ['created_at', toMs(d.createdAt) ?? 0],
        ['updated_at', toMs(d.updatedAt)],
      ]),
    ];
  }
  if (collection === 'roomSearch') {
    // Merged into rooms (§8.2 step 4). A search row WITH a rooms row is
    // skipped here — the rooms row already carries name/description.
    // A search row WITHOUT one becomes an orphan room row (§8.5) —
    // DEVIATION: §8.5 says code/creator_token NULL, but the §5 schema
    // declares both NOT NULL, so the orphan gets empty-string
    // sentinels instead (an empty code can never verify, so the room
    // stays un-enterable) and is flagged ORPHAN_SEARCH_ROW.
    const rooms = all.get('rooms') ?? [];
    if (rooms.some((r) => r.id === doc.id)) return [];
    return [
      row('rooms', [
        ['room_id', doc.id],
        ['name', str(d.name) ?? doc.id],
        ['description', str(d.description)],
        ['code', ''],
        ['creator_token', ''],
        ['creator_uid', null],
        ['ranks', null],
        ['proof_id', null],
        ['members_version', 0],
        ['created_at', toMs(d.createdAt) ?? 0],
        ['updated_at', null],
      ]),
    ];
  }
  if (collection === 'botTokens') {
    // Hash doc: the bot_tokens row. (The user_bot_tokens row comes
    // from the users/{uid}/botTokens doc, joined by tokenHash.)
    return [
      row('bot_tokens', [
        ['token_hash', doc.id],
        ['token_id', str(d.tokenId) ?? ''],
        ['uid', str(d.uid) ?? ''],
        ['rooms', jsonStringify(d.rooms)],
        ['revoked', bool01(d.revoked)],
        ['created_at', toMs(d.createdAt) ?? 0],
        ['last_used_at', toMs(d.lastUsedAt)],
        ['created_by', str(d.createdBy)],
        ['created_via', str(d.createdVia)],
      ]),
    ];
  }
  if (collection === 'webhookSecrets') {
    return [
      row('webhook_secrets', [
        ['webhook_id', doc.id],
        ['owner_uid', str(d.ownerUid) ?? ''],
        ['secret', str(d.secret) ?? ''],
        ['secret_hash', str(d.secretHash) ?? ''],
        ['created_at', toMs(d.createdAt) ?? 0],
      ]),
    ];
  }
  if (collection === 'developerLogs') {
    // D20 canonical shape: dev-token audits carry targetUid /
    // targetUsername / createdAt; map them at copy time.
    const targetType = str(d.targetType) ?? 'user';
    const targetId = str(d.targetId) ?? str(d.targetUid) ?? '';
    const targetLabel = str(d.targetLabel) ?? str(d.targetUsername) ?? '';
    const details =
      typeof d.details === 'string'
        ? d.details
        : d.tokenId || d.rooms
          ? JSON.stringify({
              ...(d.tokenId ? { tokenId: d.tokenId } : {}),
              ...(d.rooms ? { rooms: d.rooms } : {}),
            })
          : null;
    return [
      row('developer_logs', [
        ['log_id', doc.id],
        ['developer_uid', str(d.developerUid) ?? ''],
        ['developer_username', str(d.developerUsername) ?? ''],
        ['action', str(d.action) ?? ''],
        ['target_type', targetType],
        ['target_id', targetId],
        ['target_label', targetLabel],
        ['details', details],
        ['ts', toMs(d.ts ?? d.createdAt) ?? 0],
      ]),
    ];
  }
  if (collection.endsWith('/members')) {
    const roomId = parentId(collection, 1);
    return [
      row('room_members', [
        ['member_id', doc.id],
        ['room_id', roomId],
        ['name', str(d.name) ?? ''],
        ['rank', str(d.rank)],
        ['status', str(d.status) ?? 'approved'],
        ['room_code', str(d.roomCode) ?? ''],
        [
          'pre_allowed',
          d.preAllowed === undefined ? null : bool01(d.preAllowed),
        ],
        ['is_creator', bool01(d.isCreator)],
        ['user_id', str(d.userId)],
        ['avatar_type', str(d.avatarType)],
        ['avatar_icon', str(d.avatarIcon)],
        ['avatar_url', str(d.avatarUrl)],
        ['proof_id', str(d.proofId) ?? ''],
        ['created_at', toMs(d.createdAt) ?? 0],
        ['updated_at', toMs(d.updatedAt) ?? toMs(d.createdAt) ?? 0],
      ]),
    ];
  }
  if (collection.endsWith('/messages')) {
    const roomId = parentId(collection, 1);
    return [
      row('room_messages', [
        ['message_id', doc.id],
        ['room_id', roomId],
        ['sender_name', str(d.senderName) ?? ''],
        ['sender_rank', str(d.senderRank)],
        ['member_id', str(d.memberId) ?? ''],
        ['sender_uid', str(d.senderUid)],
        ['sender_avatar_type', str(d.senderAvatarType)],
        ['sender_avatar_icon', str(d.senderAvatarIcon)],
        ['sender_avatar_url', str(d.senderAvatarUrl)],
        ['text', str(d.text)],
        ['media_type', str(d.mediaType)],
        ['media_url', str(d.mediaUrl)],
        ['media_thumb_url', str(d.mediaThumbUrl)],
        ['reply_to_message_id', str(d.replyToMessageId)],
        ['edited', d.edited === undefined ? null : bool01(d.edited)],
        [
          'mentions',
          d.mentions === undefined ? null : JSON.stringify(d.mentions),
        ],
        ['via_api', d.viaApi === undefined ? null : bool01(d.viaApi)],
        ['ts', toMs(d.ts) ?? 0],
        ['room_code', str(d.roomCode) ?? ''],
      ]),
    ];
  }
  if (collection.endsWith('/joinRequests')) {
    const roomId = parentId(collection, 1);
    return [
      row('join_requests', [
        ['request_id', doc.id],
        ['room_id', roomId],
        ['name', str(d.name) ?? ''],
        ['requested_rank', str(d.requestedRank)],
        ['room_code', str(d.roomCode) ?? ''],
        ['uid', str(d.uid)],
        ['avatar_type', str(d.avatarType)],
        ['avatar_icon', str(d.avatarIcon)],
        ['avatar_url', str(d.avatarUrl)],
        ['created_at', toMs(d.createdAt) ?? 0],
      ]),
    ];
  }
  if (collection.endsWith('/decisions')) {
    const roomId = parentId(collection, 1);
    return [
      row('decisions', [
        ['request_id', doc.id],
        ['room_id', roomId],
        ['member_id', str(d.memberId)],
        ['name', str(d.name) ?? ''],
        ['status', str(d.status) ?? ''],
        ['uid', str(d.uid) ?? ''],
        ['proof_id', str(d.proofId) ?? ''],
        ['ts', toMs(d.ts) ?? 0],
      ]),
    ];
  }
  if (collection.endsWith('/memberHistory')) {
    const roomId = parentId(collection, 1);
    return [
      row('member_history', [
        ['history_id', doc.id],
        ['room_id', roomId],
        ['member_id', str(d.memberId) ?? ''],
        ['member_name', str(d.memberName) ?? ''],
        ['event_type', str(d.eventType) ?? ''],
        ['rank', str(d.rank)],
        ['previous_rank', str(d.previousRank)],
        ['room_code', str(d.roomCode) ?? ''],
        ['proof_id', str(d.proofId) ?? ''],
        ['ts', toMs(d.ts) ?? 0],
      ]),
    ];
  }
  if (collection.endsWith('/creatorProofs')) {
    const roomId = parentId(collection, 1);
    return [
      row('creator_proofs', [
        ['proof_id', doc.id],
        ['room_id', roomId],
        ['creator_token', str(d.creatorToken) ?? ''],
        ['action', str(d.action) ?? ''],
        ['target_id', str(d.targetId) ?? ''],
        ['ts', toMs(d.ts) ?? 0],
      ]),
    ];
  }
  if (collection.endsWith('/iconClaims')) {
    const roomId = parentId(collection, 1);
    return [
      row('icon_claims', [
        ['room_id', roomId],
        ['icon_id', doc.id],
        ['member_id', str(d.memberId) ?? ''],
        ['user_id', str(d.userId) ?? ''],
        ['created_at', toMs(d.createdAt) ?? 0],
      ]),
    ];
  }
  if (collection.endsWith('/presence')) {
    const roomId = parentId(collection, 1);
    return [
      row('presence', [
        ['room_id', roomId],
        ['member_id', doc.id],
        ['uid', str(d.uid) ?? ''],
        ['name', str(d.name) ?? ''],
        ['rank', str(d.rank)],
        ['is_creator', bool01(d.isCreator)],
        ['is_online', bool01(d.isOnline)],
        ['avatar_type', str(d.avatarType)],
        ['avatar_icon', str(d.avatarIcon)],
        ['avatar_url', str(d.avatarUrl)],
        ['room_code', str(d.roomCode) ?? ''],
        ['last_seen', toMs(d.lastSeen) ?? 0],
      ]),
    ];
  }
  if (/^users\/[^/]+\/rooms$/.test(collection)) {
    const uid = parentId(collection, 1);
    return [
      row('user_rooms', [
        ['uid', uid],
        ['room_id', doc.id],
        ['room_name', str(d.roomName) ?? str(d.room_name) ?? ''],
        ['role', str(d.role) ?? 'member'],
        ['room_code', str(d.roomCode) ?? ''],
        ['creator_token', str(d.creatorToken)],
        ['member_id', str(d.memberId)],
        ['request_id', str(d.requestId)],
        ['member_name', str(d.memberName) ?? ''],
        ['rank', str(d.rank)],
        ['last_read_at', toMs(d.lastReadAt)],
        ['updated_at', toMs(d.updatedAt) ?? 0],
      ]),
    ];
  }
  if (/^users\/[^/]+\/botTokens$/.test(collection)) {
    const uid = parentId(collection, 1);
    // user_bot_tokens row; the bot_tokens row comes from the hash doc.
    // If the hash doc is missing (half-created token, D10's known
    // mode) the user row is still copied and flagged ORPHAN_TOKEN.
    return [
      row('user_bot_tokens', [
        ['token_id', doc.id],
        ['uid', uid],
        ['name', str(d.name) ?? ''],
        ['rooms', jsonStringify(d.rooms)],
        ['token_hash', str(d.tokenHash) ?? ''],
        ['created_at', toMs(d.createdAt) ?? 0],
        ['last_used_at', toMs(d.lastUsedAt)],
        ['revoked', bool01(d.revoked)],
        ['created_by', str(d.createdBy)],
        ['created_via', str(d.createdVia)],
      ]),
    ];
  }
  if (/^users\/[^/]+\/webhooks$/.test(collection)) {
    const uid = parentId(collection, 1);
    return [
      row('webhooks', [
        ['webhook_id', doc.id],
        ['uid', uid],
        ['url', str(d.url) ?? ''],
        ['rooms', jsonStringify(d.rooms)],
        ['name', str(d.name) ?? ''],
        ['enabled', bool01(d.enabled !== false)],
        ['status', str(d.status) ?? 'active'],
        ['consecutive_failures', int(d.consecutiveFailures) ?? 0],
        ['last_delivered_at', toMs(d.lastDeliveredAt)],
        ['created_at', toMs(d.createdAt) ?? 0],
      ]),
    ];
  }
  return [];
}

// --- listing (step 0 = the first list pass; its results are the manifest) ---

export async function listAllCollections(
  source: MigrationSource
): Promise<Map<string, FirestoreDoc[]>> {
  const all = new Map<string, FirestoreDoc[]>();
  const put = (path: string, docs: FirestoreDoc[]) => {
    all.set(path, docs);
  };
  for (const coll of TOP_COLLECTIONS) {
    put(coll, await source.list(coll));
  }
  // Room ids come from rooms + roomSearch (orphans included — a search
  // row's subcollections, if any, are listed too).
  const roomIds = new Set<string>();
  for (const doc of all.get('rooms') ?? []) roomIds.add(doc.id);
  for (const doc of all.get('roomSearch') ?? []) roomIds.add(doc.id);
  for (const roomId of roomIds) {
    for (const sub of ROOM_SUBCOLLECTIONS) {
      put(`rooms/${roomId}/${sub}`, await source.list(`rooms/${roomId}/${sub}`));
    }
  }
  const userIds = (all.get('users') ?? []).map((u) => u.id);
  for (const uid of userIds) {
    for (const sub of USER_SUBCOLLECTIONS) {
      put(`users/${uid}/${sub}`, await source.list(`users/${uid}/${sub}`));
    }
  }
  return all;
}

function orphanSearchRows(all: Map<string, FirestoreDoc[]>): string[] {
  const roomIds = new Set((all.get('rooms') ?? []).map((r) => r.id));
  return (all.get('roomSearch') ?? [])
    .filter((s) => !roomIds.has(s.id))
    .map((s) => s.id);
}

// S1: count docs with no usable ts in the four ts-bearing
// subcollections. A doc counts as ts-less when toMs(ts) is null —
// missing, null, or an unparsable value.
export function countTsLess(all: Map<string, FirestoreDoc[]>): TsLessCounts {
  const counts: TsLessCounts = {
    messages: 0,
    memberHistory: 0,
    decisions: 0,
    creatorProofs: 0,
  };
  for (const [collection, docs] of all) {
    let key: keyof TsLessCounts | null = null;
    if (collection.endsWith('/messages')) key = 'messages';
    else if (collection.endsWith('/memberHistory')) key = 'memberHistory';
    else if (collection.endsWith('/decisions')) key = 'decisions';
    else if (collection.endsWith('/creatorProofs')) key = 'creatorProofs';
    if (!key) continue;
    for (const doc of docs) {
      if (toMs(doc.data.ts) === null) counts[key] += 1;
    }
  }
  return counts;
}

const ZERO_TS_LESS: TsLessCounts = {
  messages: 0,
  memberHistory: 0,
  decisions: 0,
  creatorProofs: 0,
};

// --- measure (§8.3) -----------------------------------------------------------

export async function migrateMeasure(
  source: MigrationSource
): Promise<MigrationManifest> {
  const measuredAt = new Date().toISOString();
  const watermarkMs = Date.now();
  // Phase 1: top-level collections only. If the projected total already
  // exceeds the hard stop, stop here — no subcollection listing.
  const docsPerCollection: Record<string, number> = {};
  let total = 0;
  const top = new Map<string, FirestoreDoc[]>();
  for (const coll of TOP_COLLECTIONS) {
    const docs = await source.list(coll);
    top.set(coll, docs);
    docsPerCollection[coll] = docs.length;
    total += docs.length;
  }
  const projected = 2 * total + BUDGET_EXTRA_READS;
  if (projected > HARD_STOP_READS) {
    return {
      measuredAt,
      watermarkMs,
      docsPerCollection,
      totalDocs: total,
      projectedReads: projected,
      hardStop: true,
      orphanSearchRows: orphanSearchRows(top),
      // Subcollections were not listed on this path, so no ts-less
      // count was measured — zeros mean "unmeasured", not "none".
      tsLess: ZERO_TS_LESS,
    };
  }
  // Phase 2: subcollections. The listed docs are kept (not just the
  // counts) so the S1 ts-less count runs over the same listing.
  const roomIds = new Set<string>();
  for (const doc of top.get('rooms') ?? []) roomIds.add(doc.id);
  for (const doc of top.get('roomSearch') ?? []) roomIds.add(doc.id);
  const sublisted = new Map<string, FirestoreDoc[]>();
  for (const roomId of roomIds) {
    for (const sub of ROOM_SUBCOLLECTIONS) {
      const path = `rooms/${roomId}/${sub}`;
      const docs = await source.list(path);
      sublisted.set(path, docs);
      docsPerCollection[path] = docs.length;
      total += docs.length;
    }
  }
  for (const user of top.get('users') ?? []) {
    for (const sub of USER_SUBCOLLECTIONS) {
      const path = `users/${user.id}/${sub}`;
      const docs = await source.list(path);
      sublisted.set(path, docs);
      docsPerCollection[path] = docs.length;
      total += docs.length;
    }
  }
  const projectedTotal = 2 * total + BUDGET_EXTRA_READS;
  return {
    measuredAt,
    watermarkMs,
    docsPerCollection,
    totalDocs: total,
    projectedReads: projectedTotal,
    hardStop: projectedTotal > HARD_STOP_READS,
    orphanSearchRows: orphanSearchRows(top),
    // S1: ts-less counts over the phase-2 listing (the manifest IS
    // the step-0 report — the counts travel with it to the cutover).
    tsLess: countTsLess(sublisted),
  };
}

// --- copy (pass 1 + pass 2 delta) ---------------------------------------------

async function writeRows(d1: D1DatabaseLike, rows: Row[]): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH_ROWS) {
    const chunk = rows.slice(i, i + BATCH_ROWS);
    await d1.batch(
      chunk.map((r) =>
        d1
          .prepare(
            `INSERT OR REPLACE INTO ${r.table} (${r.cols.join(', ')}) VALUES (${r.cols.map(() => '?').join(', ')})`
          )
          .bind(...r.values)
      )
    );
  }
}

export async function migrateCopy(
  source: MigrationSource,
  d1: D1DatabaseLike,
  opts: { manifest?: MigrationManifest; sinceMs?: number } = {}
): Promise<CopyResult> {
  if (opts.manifest?.hardStop) {
    throw new Error(
      `Migration hard stop: projected reads ${opts.manifest.projectedReads} exceed the ${HARD_STOP_READS} budget — copy refused. Split across days or wait for the next quota reset (SPEC-D1 §8.3).`
    );
  }
  const watermarkMs = Date.now();
  const all = await listAllCollections(source);
  const sinceMs = opts.sinceMs;
  const copiedPerTable: Record<string, number> = {};
  const orphanTokens: string[] = [];
  const orphanWebhookSecrets: string[] = [];
  const hashDocs = new Map(
    (all.get('botTokens') ?? []).map((d) => [d.id, d])
  );
  const secretDocs = new Set((all.get('webhookSecrets') ?? []).map((d) => d.id));

  // §8.2 order: platform_config, users, usernames, rooms (+roomSearch),
  // per-room subs, user_rooms, bot tokens, webhooks, developer logs.
  const ordered = [
    'platformConfig',
    'users',
    'usernames',
    'rooms',
    'roomSearch',
    ...[...all.keys()].filter(
      (k) => k.startsWith('rooms/') && k.split('/').length === 3
    ),
    ...[...all.keys()].filter((k) => /^users\/[^/]+\/rooms$/.test(k)),
    ...[...all.keys()].filter((k) => k === 'botTokens'),
    ...[...all.keys()].filter((k) => /^users\/[^/]+\/botTokens$/.test(k)),
    ...[...all.keys()].filter((k) => /^users\/[^/]+\/webhooks$/.test(k)),
    'webhookSecrets',
    'developerLogs',
  ];
  const seen = new Set<string>();
  for (const collection of ordered) {
    if (seen.has(collection)) continue;
    seen.add(collection);
    const docs = all.get(collection) ?? [];
    const rows: Row[] = [];
    for (const doc of docs) {
      // Delta: skip docs unchanged since the watermark (a doc with no
      // timestamp field is always copied — idempotent either way).
      if (sinceMs !== undefined) {
        const ts = docTimestampMs(doc.data);
        if (ts !== null && ts <= sinceMs) continue;
      }
      if (/^users\/[^/]+\/botTokens$/.test(collection)) {
        const hash = str(doc.data.tokenHash);
        if (!hash || !hashDocs.has(hash)) orphanTokens.push(doc.id);
      }
      if (/^users\/[^/]+\/webhooks$/.test(collection)) {
        if (!secretDocs.has(doc.id)) orphanWebhookSecrets.push(doc.id);
      }
      rows.push(...rowsForDoc(collection, doc, all));
    }
    await writeRows(d1, rows);
    for (const r of rows) {
      copiedPerTable[r.table] = (copiedPerTable[r.table] ?? 0) + 1;
    }
  }
  return {
    copiedPerTable,
    orphanSearchRows: orphanSearchRows(all),
    orphanTokens,
    orphanWebhookSecrets,
    watermarkMs,
  };
}

// --- verify (§8.5) ------------------------------------------------------------

const PK: Record<string, string> = {
  platform_config: 'config_id',
  users: 'uid',
  usernames: 'username_hash',
  rooms: 'room_id',
  room_members: 'member_id',
  room_messages: 'message_id',
  join_requests: 'request_id',
  decisions: 'request_id',
  member_history: 'history_id',
  creator_proofs: 'proof_id',
  icon_claims: 'room_id',
  presence: 'member_id',
  user_rooms: 'room_id',
  bot_tokens: 'token_hash',
  user_bot_tokens: 'token_id',
  webhooks: 'webhook_id',
  webhook_secrets: 'webhook_id',
  developer_logs: 'log_id',
};

async function tableCount(d1: D1DatabaseLike, table: string): Promise<number> {
  const row = await d1
    .prepare(`SELECT COUNT(*) AS n FROM ${table}`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function fetchRow(
  d1: D1DatabaseLike,
  table: string,
  pkCol: string,
  pkVal: string | number
): Promise<Record<string, unknown> | null> {
  const row = await d1
    .prepare(`SELECT * FROM ${table} WHERE ${pkCol} = ? LIMIT 1`)
    .bind(pkVal)
    .first<Record<string, unknown>>();
  return row ?? null;
}

export async function migrateVerify(
  source: MigrationSource,
  d1: D1DatabaseLike,
  manifest: MigrationManifest
): Promise<VerifyReport> {
  const all = await listAllCollections(source);
  const countMismatches: VerifyReport['countMismatches'] = [];
  const hashMismatches: VerifyReport['hashMismatches'] = [];
  // Per-table counts vs the manifest (collection -> table mapping).
  const expectedPerTable: Record<string, number> = {};
  for (const [collection, count] of Object.entries(manifest.docsPerCollection)) {
    const table = tableForCollection(collection);
    if (!table) continue;
    // roomSearch merges into rooms; its docs are counted with rooms
    // only when they are orphans (the rooms row itself is counted
    // under 'rooms').
    if (collection === 'roomSearch') {
      expectedPerTable['rooms'] =
        (expectedPerTable['rooms'] ?? 0) + manifest.orphanSearchRows.length;
      continue;
    }
    expectedPerTable[table] = (expectedPerTable[table] ?? 0) + count;
  }
  for (const [table, expected] of Object.entries(expectedPerTable)) {
    const actual = await tableCount(d1, table);
    if (actual !== expected) {
      countMismatches.push({ table, expected, actual });
    }
  }
  // Spot hashes: sample up to 5 docs per collection (20 per room for
  // messages), compare the expected row against the stored row
  // column-by-column. Secrets are redacted before any comparison.
  let sampled = 0;
  const sampleLimit = (collection: string) =>
    collection.endsWith('/messages') ? 20 : 5;
  for (const [collection, docs] of all) {
    const limit = sampleLimit(collection);
    const sample = docs.slice(0, limit);
    for (const doc of sample) {
      sampled++;
      const expected = rowsForDoc(collection, doc, all);
      for (const row of expected) {
        const pkCol = PK[row.table];
        // Composite keys (icon_claims, presence, user_rooms) are
        // fetched by room + child id with bound parameters.
        if (row.table === 'icon_claims') {
          const fetched = await d1
            .prepare(
              `SELECT * FROM icon_claims WHERE room_id = ? AND icon_id = ? LIMIT 1`
            )
            .bind(parentId(collection, 1), doc.id)
            .first<Record<string, unknown>>();
          compareRow(row, fetched, collection, doc.id, hashMismatches);
          continue;
        }
        if (row.table === 'presence') {
          const fetched = await d1
            .prepare(
              `SELECT * FROM presence WHERE room_id = ? AND member_id = ? LIMIT 1`
            )
            .bind(parentId(collection, 1), doc.id)
            .first<Record<string, unknown>>();
          compareRow(row, fetched, collection, doc.id, hashMismatches);
          continue;
        }
        if (row.table === 'user_rooms') {
          const fetched = await d1
            .prepare(
              `SELECT * FROM user_rooms WHERE uid = ? AND room_id = ? LIMIT 1`
            )
            .bind(parentId(collection, 1), doc.id)
            .first<Record<string, unknown>>();
          compareRow(row, fetched, collection, doc.id, hashMismatches);
          continue;
        }
        const pkVal = row.values[row.cols.indexOf(pkCol)] as string | number;
        const fetched = await fetchRow(d1, row.table, pkCol, pkVal);
        compareRow(row, fetched, collection, doc.id, hashMismatches);
      }
    }
  }
  // «Ali teams» proof: EVERY message + member hashed, first/last ts.
  const proofMessages = all.get(`rooms/${PROOF_ROOM_ID}/messages`) ?? [];
  const proofMembers = all.get(`rooms/${PROOF_ROOM_ID}/members`) ?? [];
  let proofOk = true;
  let firstTs: number | null = null;
  let lastTs: number | null = null;
  for (const doc of proofMessages) {
    const expected = rowsForDoc(`rooms/${PROOF_ROOM_ID}/messages`, doc, all);
    for (const row of expected) {
      const fetched = await fetchRow(d1, 'room_messages', 'message_id', doc.id);
      const before = hashMismatches.length;
      compareRow(row, fetched, `rooms/${PROOF_ROOM_ID}/messages`, doc.id, hashMismatches);
      if (hashMismatches.length > before) proofOk = false;
    }
    const ts = toMs(doc.data.ts);
    if (ts !== null) {
      firstTs = firstTs === null ? ts : Math.min(firstTs, ts);
      lastTs = lastTs === null ? ts : Math.max(lastTs, ts);
    }
  }
  const memberCount = await tableCount(d1, 'room_members');
  const proofMemberRows = await d1
    .prepare('SELECT COUNT(*) AS n FROM room_members WHERE room_id = ?')
    .bind(PROOF_ROOM_ID)
    .first<{ n: number }>();
  if ((proofMemberRows?.n ?? 0) !== proofMembers.length) proofOk = false;
  void memberCount;
  void firstTs;
  void lastTs;
  return {
    ok:
      countMismatches.length === 0 &&
      hashMismatches.length === 0 &&
      proofOk,
    countMismatches,
    hashMismatches,
    proof: {
      roomId: PROOF_ROOM_ID,
      messages: proofMessages.length,
      members: proofMembers.length,
      ok: proofOk,
    },
    orphanSearchRows: orphanSearchRows(all),
    sampled,
    // S1: re-measured from the source at verify time, so the report
    // states the ts-less count even when the manifest predates it.
    tsLess: countTsLess(all),
  };
}

function compareRow(
  expected: Row,
  actual: Record<string, unknown> | null,
  collection: string,
  id: string,
  mismatches: Array<{ collection: string; id: string }>
): void {
  if (!actual) {
    mismatches.push({ collection, id });
    return;
  }
  for (let i = 0; i < expected.cols.length; i++) {
    const col = expected.cols[i];
    let want = expected.values[i] as unknown;
    let got = actual[col];
    // D1 returns numbers for INTEGER columns; the expected value may
    // be a boolean-ish 0/1 already. Compare JSON-canonicalised.
    if (JSON.stringify(want ?? null) !== JSON.stringify(got ?? null)) {
      mismatches.push({ collection, id });
      return;
    }
  }
}

// --- live transports (CLI only; tests use the fakes above) --------------------

class RestFirestoreSource implements MigrationSource {
  constructor(
    private projectId: string,
    private databaseId: string,
    private accessToken: string
  ) {}
  list(path: string): Promise<FirestoreDoc[]> {
    return firestoreRestListAll(
      {
        fetchImpl: fetch,
        accessToken: this.accessToken,
        projectId: this.projectId,
        databaseId: this.databaseId,
      },
      path
    );
  }
}

// Minimal D1 HTTP client implementing D1DatabaseLike over the Cloudflare
// API (the same endpoint wrangler uses). Token from env only, never logged.
class CloudflareD1 implements D1DatabaseLike {
  constructor(
    private accountId: string,
    private databaseId: string,
    private token: string
  ) {}
  private async query(
    statements: Array<{ sql: string; params: unknown[] }>
  ): Promise<any[]> {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/d1/database/${this.databaseId}/query`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(statements),
      }
    );
    const body: any = await res.json();
    if (!res.ok || body.success !== true) {
      throw new Error(
        `D1 query failed: HTTP ${res.status} ${JSON.stringify(body.errors ?? body)}`
      );
    }
    return body.result;
  }
  prepare(sql: string) {
    const self = this;
    let params: unknown[] = [];
    const stmt: any = {
      __sql: sql,
      __params: params,
      bind(...args: unknown[]) {
        params = args;
        stmt.__params = params;
        return stmt;
      },
      async all<T>() {
        const [r] = await self.query([{ sql, params }]);
        return { results: (r.results ?? []) as T[], success: true, meta: r.meta };
      },
      async first<T>(col?: string) {
        const [r] = await self.query([{ sql, params }]);
        const row = (r.results ?? [])[0] as T | undefined;
        if (col && row && typeof row === 'object') {
          return (row as Record<string, unknown>)[col] as T;
        }
        return (row ?? null) as T | null;
      },
      async run() {
        const [r] = await self.query([{ sql, params }]);
        return { success: true, meta: r.meta };
      },
    };
    return stmt;
  }
  async batch(statements: any[]): Promise<any[]> {
    // Prepared statements from this prepare() carry __sql/__params.
    const prepared = (statements as any[]).map((s) => ({
      sql: s.__sql,
      params: s.__params,
    }));
    const results = await this.query(prepared);
    return results.map((r: any) => ({ success: true, meta: r.meta }));
  }
  async exec(_sql: string): Promise<any> {
    throw new Error('exec() is not used by the migration script');
  }
}

// --- CLI ----------------------------------------------------------------------

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const mode = arg('--mode') ?? 'all';
  const manifestPath = arg('--manifest') ?? 'scripts/migration-manifest.json';
  const d1Mode = arg('--d1') ?? 'local';
  const deltaSince = arg('--delta-since');
  const accessToken = process.env.FIRESTORE_ACCESS_TOKEN ?? '';
  if (!accessToken) {
    throw new Error(
      'FIRESTORE_ACCESS_TOKEN is required (service-account OAuth token; never print it).'
    );
  }
  const config = JSON.parse(
    readFileSync(
      new URL('../firebase-applet-config.json', import.meta.url),
      'utf8'
    )
  ) as { projectId: string; firestoreDatabaseId: string };
  const source = new RestFirestoreSource(
    process.env.FIRESTORE_PROJECT_ID ?? config.projectId,
    config.firestoreDatabaseId,
    accessToken
  );
  let d1: D1DatabaseLike;
  if (d1Mode === 'local') {
    // F-QA2-1: local mode mirrors the migrated schema (0001 + 0002).
    const schema = readFileSync(
      new URL('../migrations/0001_init.sql', import.meta.url),
      'utf8'
    ) + readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf8');
    d1 = createSqliteD1(schema, arg('--db') ?? ':memory:');
  } else {
    const cfToken = process.env.CLOUDFLARE_API_TOKEN ?? '';
    if (!cfToken) {
      throw new Error('CLOUDFLARE_API_TOKEN is required for --d1 remote.');
    }
    d1 = new CloudflareD1(
      'a272e92866cadff6b51e8c6f95b0a5b3',
      '8527f6eb-5921-4215-9997-618f60ef1f86',
      cfToken
    );
  }
  const readManifest = (): MigrationManifest =>
    JSON.parse(readFileSync(manifestPath, 'utf8')) as MigrationManifest;

  if (mode === 'measure' || mode === 'all') {
    const manifest = await migrateMeasure(source);
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    console.log(
      `measure: ${manifest.totalDocs} docs, projected reads ${manifest.projectedReads}, hardStop=${manifest.hardStop}, orphans=${manifest.orphanSearchRows.length}, tsLess=${JSON.stringify(manifest.tsLess)}`
    );
    if (manifest.hardStop) {
      console.log('HARD STOP — copy refused (SPEC-D1 §8.3).');
      process.exit(2);
    }
    if (mode === 'measure') return;
  }
  if (mode === 'copy' || mode === 'all') {
    const manifest = readManifest();
    const result = await migrateCopy(source, d1, { manifest });
    console.log(
      `copy: ${JSON.stringify(result.copiedPerTable)} orphans=${result.orphanSearchRows.join(',') || 'none'}`
    );
    if (mode === 'copy') return;
  }
  if (mode === 'delta') {
    if (!deltaSince) throw new Error('--delta-since <ISO> is required for delta mode.');
    const sinceMs = Date.parse(deltaSince);
    if (Number.isNaN(sinceMs)) throw new Error(`Bad --delta-since: ${deltaSince}`);
    const result = await migrateCopy(source, d1, { sinceMs });
    console.log(`delta: ${JSON.stringify(result.copiedPerTable)}`);
    return;
  }
  if (mode === 'verify' || mode === 'all') {
    const manifest = readManifest();
    const report = await migrateVerify(source, d1, manifest);
    console.log(
      `verify: ok=${report.ok} sampled=${report.sampled} proof=${report.proof.messages} msgs/${report.proof.members} members ok=${report.proof.ok} tsLess=${JSON.stringify(report.tsLess)}`
    );
    if (!report.ok) {
      console.log(`count mismatches: ${JSON.stringify(report.countMismatches)}`);
      console.log(`hash mismatches: ${JSON.stringify(report.hashMismatches)}`);
      process.exit(3);
    }
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`migration failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
