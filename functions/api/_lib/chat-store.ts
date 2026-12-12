// SPEC-D1-1.0.0 §6 — the chat data seam.
//
// Every server handler reads/writes chat data ONLY through a ChatStore.
// Two implementations exist:
//   - FirestoreChatStore (firestore-store.ts): the reference
//     implementation over the service-account REST API. Kept until
//     cutover so the §11 contract tests can compare D1 against it.
//   - D1ChatStore (d1-store.ts): SQL over a D1DatabaseLike binding
//     (production: env.CHAT_DB; local/tests: the bun:sqlite shim).
//
// Docs are Firestore-shaped: { id, data } where timestamps are Date
// objects, arrays are arrays and booleans are booleans — the D1
// implementation maps rows to this shape at the boundary (D2/D3), so
// no handler logic changes when the backend changes. A store method
// throws D1Error / FirestoreRestError on backend failure (D19 —
// fail closed, never a silent empty answer); a genuinely-missing row
// returns null / false, exactly like the REST helpers.
//
// Compatibility: functions that historically took a FirestoreRestDeps
// accept `ChatStore | FirestoreRestDeps`; asStore() wraps a rest deps
// object in a FirestoreChatStore, so existing tests keep passing
// untouched while handlers move to the store.
import {
  FirestoreRestError,
  type FirestoreDoc,
  type FirestoreRestDeps,
} from './firestore-rest.ts';
import { D1Error } from './d1.ts';
import { FirestoreChatStore } from './firestore-store.ts';

export type { FirestoreDoc };

export function isStoreError(e: unknown): boolean {
  return e instanceof FirestoreRestError || e instanceof D1Error;
}

// --- keyset pagination cursors (S3, spec §6.3) --------------------------
// A page cursor is an opaque base64url JSON object {t, id}: t is the
// sort timestamp in ms (createdAt for users/rooms, ts for logs), id is
// the row id tiebreak. Lists sort by (t DESC, id DESC), so the next
// page is "t < ct OR (t = ct AND id < cid)". Both stores honour the
// same cursor, so a cursor minted from one backend works on the other.
export interface PageCursor {
  t: number;
  id: string;
}

export function encodePageCursor(t: number, id: string): string {
  const json = JSON.stringify({ t, id });
  // base64url without padding; Buffer is available in Workers + Node.
  return Buffer.from(json, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function decodePageCursor(cursor: string): PageCursor | null {
  try {
    const b64 = cursor.replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(b64, 'base64').toString('utf-8');
    const parsed: unknown = JSON.parse(json);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof (parsed as any).t !== 'number' ||
      !Number.isFinite((parsed as any).t) ||
      typeof (parsed as any).id !== 'string' ||
      (parsed as any).id.length === 0
    ) {
      return null;
    }
    return { t: (parsed as any).t, id: (parsed as any).id };
  } catch {
    return null;
  }
}

/** ms value of a Firestore-shaped timestamp field (Date → ms, else 0). */
export function docTsMs(doc: FirestoreDoc, field: string): number {
  const v = doc.data[field];
  return v instanceof Date ? v.getTime() : 0;
}

export function asStore(input: ChatStore | FirestoreRestDeps): ChatStore {
  if (
    input &&
    typeof input === 'object' &&
    'kind' in input &&
    (input.kind === 'firestore' || input.kind === 'd1')
  ) {
    return input as ChatStore;
  }
  return new FirestoreChatStore(input as FirestoreRestDeps);
}

export interface MessagesPage {
  docs: FirestoreDoc[];
  hasMore: boolean;
}

export interface DeleteRoomCounts {
  messages: number;
  members: number;
  joinRequests: number;
  decisions: number;
  memberHistory: number;
  creatorProofs: number;
  presence: number;
  userRooms: number;
  // Message reports carry reporter_uid + free-text details: they die
  // with the room, never orphaned (Konan privacy fix).
  reports: number;
}

// SPEC-DELUSER-1.0.0 §4 — counts for the complete user delete: every
// row the cascade removes for one uid (same shape discipline as
// DeleteRoomCounts: count first, then delete, return the counts).
export interface DeleteUserCounts {
  users: number;
  usernames: number;
  userRooms: number;
  roomMembers: number;
  presence: number;
  iconClaims: number;
  joinRequests: number;
  botTokens: number;
  userBotTokens: number;
  webhooks: number;
  webhookSecrets: number;
  // SPEC-DELUSER-ROOMS §B2 — the purge also takes the user's messages,
  // decisions and member-history rows («كأن لم يستخدم»).
  roomMessages: number;
  decisions: number;
  memberHistory: number;
  // Reports the user filed (reporter_uid + details) die with the
  // account too — «كأن لم يستخدم» (Konan privacy fix).
  reports: number;
}

// SPEC-DELUSER-ROOMS-1.0.0 §A1 — one batched pointer read for the
// developer dashboard: the display links for a page of users
// (role creator|member only) plus the TRUE per-user total, so a capped
// list never lies about the count. `links` is capped at 100 per user,
// ordered updated_at DESC (room_id DESC tiebreak); `totals` is uncapped.
export interface UserRoomLinkRow {
  uid: string;
  roomId: string;
  roomName: string;
  role: string;
}

export interface UserRoomLinks {
  links: UserRoomLinkRow[];
  totals: Record<string, number>;
}

export const MAX_USER_ROOM_LINKS = 100;

// SPEC-NOTIF-1.1.0 §8 — one push subscription = one device. The row is
// transport-neutral (endpoint + p256dh + auth); fcm_token is reserved
// for the later FCM upgrade and NULL in v1.
export interface PushSubscriptionRecord {
  endpoint: string;
  uid: string;
  p256dh: string;
  auth: string;
  fcmToken: string | null;
  createdAtMs: number;
  lastSeenAtMs: number;
}

export interface ChatStore {
  readonly kind: 'firestore' | 'd1';

  // --- push notifications (SPEC-NOTIF-1.1.0 §8) -------------------------
  // Stored in D1 only (migration 0004). The Firestore reference store
  // has no push tables and these methods throw there — Firestore is an
  // untouched archive, never a push backend.
  listPushSubscriptions(uid: string): Promise<PushSubscriptionRecord[]>;
  // Grouped by uid; uids with no subscriptions are absent from the map.
  listPushSubscriptionsForUsers(
    uids: string[]
  ): Promise<Record<string, PushSubscriptionRecord[]>>;
  // Insert, or refresh last_seen_at (+keys) when the endpoint exists.
  upsertPushSubscription(
    sub: { endpoint: string; uid: string; p256dh: string; auth: string },
    nowMs: number
  ): Promise<void>;
  deletePushSubscription(endpoint: string): Promise<void>;
  deletePushSubscriptionsForUser(uid: string): Promise<void>;
  // null = no row = enabled (subscribing itself means consent).
  getPushSetting(uid: string): Promise<boolean | null>;
  putPushSetting(uid: string, enabled: boolean, nowMs: number): Promise<void>;
  // null = no row = not muted.
  getPushMute(uid: string, roomId: string): Promise<boolean | null>;
  putPushMute(
    uid: string,
    roomId: string,
    muted: boolean,
    nowMs: number
  ): Promise<void>;
  deletePushMute(uid: string, roomId: string): Promise<void>;

  // --- platform config -------------------------------------------------
  getPlatformConfig(): Promise<FirestoreDoc | null>;
  getDeveloperConfig(): Promise<FirestoreDoc | null>;
  putPlatformConfig(
    configId: string,
    flags: Record<string, unknown>,
    updatedAtMs: number
  ): Promise<void>;
  putDeveloperConfig(uid: string, updatedAtMs: number): Promise<void>;

  // --- users + username claims ------------------------------------------
  getUser(uid: string): Promise<FirestoreDoc | null>;
  putUser(uid: string, data: Record<string, unknown>): Promise<void>;
  patchUser(uid: string, patch: Record<string, unknown>): Promise<boolean>;
  // Lists sort by (createdAt DESC, uid DESC); cursor is an opaque
  // page cursor (see encodePageCursor).
  listUsers(limit: number, cursor?: string): Promise<FirestoreDoc[]>;
  getUsernameClaim(hash: string): Promise<FirestoreDoc | null>;
  putUsernameClaim(
    hash: string,
    data: Record<string, unknown>
  ): Promise<void>;
  // Claim a username + create the profile row if missing, atomically
  // on D1 (INSERT ... ON CONFLICT DO NOTHING for the users row — an
  // existing profile is never wiped). Returns 'ok' | 'taken'.
  // S8: only a UNIQUE-constraint failure returns 'taken'; any other
  // store error THROWS (the caller maps it to a 500).
  claimUsernameBundle(
    hash: string,
    claimData: Record<string, unknown>,
    uid: string,
    userData: Record<string, unknown>
  ): Promise<'ok' | 'taken'>;

  // --- rooms -------------------------------------------------------------
  getRoom(roomId: string): Promise<FirestoreDoc | null>;
  putRoom(roomId: string, data: Record<string, unknown>): Promise<void>;
  listRoomsPublic(q: string | null, limit: number): Promise<FirestoreDoc[]>;
  /** Developer admin list: full room rows (code, creatorUid) — never public.
   *  Sorts by (createdAt DESC, room_id DESC); cursor is an opaque
   *  page cursor (see encodePageCursor). */
  listRoomsAdmin(limit: number, cursor?: string): Promise<FirestoreDoc[]>;
  patchRoom(
    roomId: string,
    patch: Record<string, unknown>
  ): Promise<boolean>;
  bumpMembersVersion(roomId: string): Promise<void>;
  // F-QA2-1: bumped on every message mutation (send/edit/delete) so
  // the version endpoint can tell clients to re-fetch the full first
  // page — the poll protocol carries no delete/edit signal.
  // Mirrors bumpMembersVersion (D1: real counter; Firestore reference
  // store: no-op, the version endpoint reads 0 there).
  bumpMessagesVersion(roomId: string): Promise<void>;

  // --- per-user room pointers --------------------------------------------
  getUserRoomEntry(uid: string, roomId: string): Promise<FirestoreDoc | null>;
  putUserRoomEntry(
    uid: string,
    roomId: string,
    data: Record<string, unknown>
  ): Promise<void>;
  listUserRooms(uid: string): Promise<FirestoreDoc[]>;
  listUserRoomsForUids(uids: string[]): Promise<UserRoomLinks>;
  // SPEC-DELUSER-ROOMS §B2 — the (room, message) pairs a user posted,
  // so the delete handler can maintain room-latest + messagesVersion
  // per affected room after the purge.
  listUserMessageRefs(uid: string): Promise<Array<{ roomId: string; messageId: string }>>;
  listRoomUserEntries(roomId: string): Promise<FirestoreDoc[]>;
  deleteUserRoomEntry(uid: string, roomId: string): Promise<boolean>;

  // --- room members --------------------------------------------------------
  getRoomMember(roomId: string, memberId: string): Promise<FirestoreDoc | null>;
  putRoomMember(
    roomId: string,
    memberId: string,
    data: Record<string, unknown>
  ): Promise<void>;
  listRoomMembers(roomId: string): Promise<FirestoreDoc[]>;
  countRoomMembers(roomId: string): Promise<number>;
  findRoomMemberByUser(
    roomId: string,
    uid: string
  ): Promise<FirestoreDoc | null>;
  patchRoomMember(
    roomId: string,
    memberId: string,
    patch: Record<string, unknown>
  ): Promise<boolean>;

  // --- messages ------------------------------------------------------------
  getMessage(roomId: string, messageId: string): Promise<FirestoreDoc | null>;
  listMessagesAfter(
    roomId: string,
    afterId: string | null,
    limit: number
  ): Promise<MessagesPage>;
  // Newest `limit` messages, chronological (msgload fix: first paint
  // must not page the whole history from the oldest message).
  listLatestMessages?(roomId: string, limit: number): Promise<MessagesPage>;
  listRoomMessages(roomId: string, limit: number): Promise<FirestoreDoc[]>;
  // Member-messages panel: one sender's messages, newest first.
  // Optional so test doubles without it fall back to a filtered scan.
  listMessagesBySender?(
    roomId: string,
    senderUid: string,
    limit: number
  ): Promise<MessagesPage>;
  createMessage(
    roomId: string,
    messageId: string,
    data: Record<string, unknown>
  ): Promise<boolean>;
  patchMessage(
    roomId: string,
    messageId: string,
    patch: Record<string, unknown>
  ): Promise<boolean>;
  deleteMessage(roomId: string, messageId: string): Promise<boolean>;

  // --- join requests / decisions / history / proofs -------------------------
  getJoinRequest(roomId: string, requestId: string): Promise<FirestoreDoc | null>;
  listJoinRequests(roomId: string): Promise<FirestoreDoc[]>;
  createJoinRequest(
    roomId: string,
    requestId: string,
    data: Record<string, unknown>
  ): Promise<boolean>;
  deleteJoinRequest(roomId: string, requestId: string): Promise<boolean>;
  getDecision(roomId: string, requestId: string): Promise<FirestoreDoc | null>;
  createDecision(
    roomId: string,
    requestId: string,
    data: Record<string, unknown>
  ): Promise<boolean>;
  listDecisions(roomId: string): Promise<FirestoreDoc[]>;
  createMemberHistory(
    roomId: string,
    historyId: string,
    data: Record<string, unknown>
  ): Promise<boolean>;
  listMemberHistory(roomId: string): Promise<FirestoreDoc[]>;
  createCreatorProof(
    roomId: string,
    proofId: string,
    data: Record<string, unknown>
  ): Promise<boolean>;

  // --- icon claims -----------------------------------------------------------
  getIconClaim(roomId: string, iconId: string): Promise<FirestoreDoc | null>;
  listIconClaims(roomId: string): Promise<FirestoreDoc[]>;
  // O2: only a UNIQUE-constraint failure returns 'taken'; any other
  // store error THROWS (the caller maps it to a 500). Same rule as
  // claimUsernameBundle (S8).
  claimIcon(
    roomId: string,
    iconId: string,
    memberId: string,
    userId: string,
    createdAtMs: number
  ): Promise<'ok' | 'taken'>;
  releaseIconClaim(roomId: string, memberId: string): Promise<void>;

  // --- presence ----------------------------------------------------------------
  listPresence(roomId: string, sinceMs: number): Promise<FirestoreDoc[]>;
  upsertPresence(
    roomId: string,
    memberId: string,
    data: Record<string, unknown>
  ): Promise<void>;

  // --- bot tokens ---------------------------------------------------------------
  getBotTokenByHash(hash: string): Promise<FirestoreDoc | null>;
  listUserBotTokens(uid: string): Promise<FirestoreDoc[]>;
  getUserBotToken(uid: string, tokenId: string): Promise<FirestoreDoc | null>;
  createBotTokenPair(
    hash: string,
    hashData: Record<string, unknown>,
    tokenId: string,
    userData: Record<string, unknown>
  ): Promise<boolean>;
  revokeBotToken(
    uid: string,
    tokenId: string
  ): Promise<'ok' | 'not-found' | 'failed'>;
  touchBotTokenLastUsed(hash: string, at: Date): Promise<void>;

  // --- webhooks --------------------------------------------------------------------
  listUserWebhooks(uid: string): Promise<FirestoreDoc[]>;
  getUserWebhook(uid: string, webhookId: string): Promise<FirestoreDoc | null>;
  getWebhookSecret(webhookId: string): Promise<FirestoreDoc | null>;
  createWebhookPair(
    uid: string,
    webhookId: string,
    hookData: Record<string, unknown>,
    secretData: Record<string, unknown>
  ): Promise<boolean>;
  deleteWebhookPair(uid: string, webhookId: string): Promise<boolean>;
  patchWebhook(
    uid: string,
    webhookId: string,
    patch: Record<string, unknown>
  ): Promise<boolean>;

  // --- developer logs ---------------------------------------------------------------
  createDeveloperLog(
    logId: string,
    entry: Record<string, unknown>
  ): Promise<void>;
  // Lists sort by (ts DESC, log_id DESC); cursor is an opaque
  // page cursor (see encodePageCursor).
  listDeveloperLogs(limit: number, cursor?: string): Promise<FirestoreDoc[]>;

  // --- developer room delete -----------------------------------------------------------
  deleteRoomCascade(roomId: string): Promise<DeleteRoomCounts>;

  // --- developer user delete (SPEC-DELUSER-1.0.0 §4) ---------------------------
  // The ONLY delete path for users: the cascade removes the users row,
  // the username claim, memberships, presence, icon claims, pending
  // join requests, bot-token pairs and webhook pairs in one batch
  // (D1) / sequentially (Firestore reference). Messages, decisions,
  // member history, creator proofs, rooms and audit logs are KEPT.
  deleteUserCascade(uid: string): Promise<DeleteUserCounts>;
  // Rooms where the uid is creator_uid, newest first. Used ONLY by the
  // creator-block in deleteDevUser.
  listRoomsByCreatorUid(uid: string): Promise<FirestoreDoc[]>;

  // --- multi-row bundles (SPEC §6.3: ONE batch() on D1; the
  // Firestore reference store performs the same writes sequentially) ---
  // SPEC-JOINCODE-1.0.0 §5 (D3): direct join by a valid room code — one
  // atomic batch: insert the approved member + upsert user_rooms to
  // 'member' + joined history row + delete any pending request for the
  // same uid in the same room + bump members_version. No decision row,
  // no creator proof: a direct join is not a creator action (D4).
  joinDirectlyBundle(
    roomId: string,
    memberId: string,
    memberData: Record<string, unknown>,
    uid: string,
    userRoomData: Record<string, unknown>,
    historyId: string,
    historyData: Record<string, unknown>
  ): Promise<boolean>;
  createRoomBundle(
    roomId: string,
    roomData: Record<string, unknown>,
    memberId: string,
    memberData: Record<string, unknown>,
    userRoomData: Record<string, unknown>,
    historyId: string,
    historyData: Record<string, unknown>
  ): Promise<boolean>;
  createJoinRequestBundle(
    roomId: string,
    requestId: string,
    requestData: Record<string, unknown>,
    uid: string,
    userRoomData: Record<string, unknown>
  ): Promise<boolean>;
  approveJoinBundle(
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
  ): Promise<boolean>;
  rejectJoinBundle(
    roomId: string,
    requestId: string,
    decisionData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean>;
  removeMemberBundle(
    roomId: string,
    memberId: string,
    uid: string | null,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean>;
  // SPEC-LAUNCH-ITEM2 — ban: same shape as removeMemberBundle, but
  // the member doc lands on status 'banned' (not 'removed'), so the
  // join paths can refuse re-entry. The icon claim is released like
  // a removal; the user_rooms pointer goes to role 'removed'.
  banMemberBundle(
    roomId: string,
    memberId: string,
    uid: string | null,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean>;
  // SPEC-LAUNCH-ITEM2 — unban: the mirror image — status back to
  // 'approved', pointer role back to 'member', history 'unbanned'.
  unbanMemberBundle(
    roomId: string,
    memberId: string,
    uid: string | null,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean>;
  // SPEC-LAUNCH-ITEM2 — message reports (migration 0006). data:
  // { messageId, reporterUid, reporterName, reason, details?, createdAt }.
  // The reporter uid is stored (dedupe + audit) but NEVER returned by
  // the list endpoint — listReports rows are mapped by the handler.
  createReport(
    roomId: string,
    reportId: string,
    data: Record<string, unknown>
  ): Promise<boolean>;
  listReports(roomId: string): Promise<FirestoreDoc[]>;
  // Room tasks (migration 0015): one row per (message, assignee)
  // created when the room's task source mentions a member. data:
  // { messageId, sourceUid, sourceName, assigneeUid, assigneeName,
  //   text, status: 'pending'|'done', createdAt, doneAt?, updatedAt }.
  // createRoomTask is create-if-absent (false = already existed), so
  // a retried post-write hook never duplicates a task.
  createRoomTask(
    roomId: string,
    taskId: string,
    data: Record<string, unknown>
  ): Promise<boolean>;
  // Newest first, capped by the caller-facing handler.
  listRoomTasks(roomId: string, limit: number): Promise<FirestoreDoc[]>;
  getRoomTask(roomId: string, taskId: string): Promise<FirestoreDoc | null>;
  patchRoomTask(
    roomId: string,
    taskId: string,
    patch: Record<string, unknown>
  ): Promise<boolean>;
  countPendingRoomTasks(roomId: string, assigneeUid: string): Promise<number>;
  updateRoomSettingsBundle(
    roomId: string,
    roomPatch: Record<string, unknown>,
    newName: string | null,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean>;
}
