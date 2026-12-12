// Agent management (2026-12-12) — the room creator manages the
// accounts of members who declared themselves «وكيل AI» (member_type
// 'ai') in that room: change the account password, manage its bot
// tokens and webhooks, without logging into the agent account.
//
// Human protection is server-enforced on EVERY action by
// resolveAgentTarget: caller must be the room creator, target must be
// an approved member of THIS room, target is never the caller, and
// member_type must be exactly 'ai' — human and undeclared members are
// untouchable (403). Nobody can reclassify anyone: type is written
// only by the member themself (rooms-api parseMemberType paths).
//
// Every successful action writes a developer_logs audit entry
// (actor/target/room, ids only — never a password, token text/hash or
// webhook secret). Audit is best-effort like the existing dev audits;
// the response carries auditRecorded so the UI can warn if it failed.
import {
  generateBotTokenText,
  MAX_ACTIVE_BOT_TOKENS,
  revokeBotTokenFor,
} from '../bot-tokens.ts';
import { generateWebhookSecret, randomBase64Url } from '../webhooks.ts';
import { isStoreError, type ChatStore } from './chat-store.ts';
import type { FirestoreDoc } from './firestore-rest.ts';
import {
  checkCoarseRateLimit,
  isChatApiFlagEnabled,
  resolveChatStore,
  sha256Hex,
  verifyFirebaseIdToken,
  type GuardDeps,
} from './notify-guard.ts';
import { createFirebaseAuthUser, deleteFirebaseAuthUser, updateFirebaseAuthUserPassword, type CreateAuthUserResult } from './service-account.ts';
import { generateMessageId } from './room-messages.ts';
import { isPublicHttpsWebhookUrl } from './webhook-deliver.ts';
import { releaseKvCounter, reserveKvCounter, resolveKv } from './kv-d1.ts';
import { checkWebhookCreationLimits } from './webhook-limits.ts';

// Stronger than the signup minimum (6, src/services/auth.ts
// PASSWORD_CONSTRAINTS) — a creator-set agent password guards an
// account its owner may not watch daily. Max matches signup (128).
export const AGENT_PASSWORD_MIN_LENGTH = 8;
export const AGENT_PASSWORD_MAX_LENGTH = 128;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface AgentManagementResult {
  status: number;
  payload: Record<string, unknown>;
  retryAfterSeconds?: number;
}

export interface AgentManagementDeps extends GuardDeps {
  kv?: any;
  // Test seam for Firebase Auth user creation.
  createAuthUser?: (
    email: string,
    password: string,
    displayName: string
  ) => Promise<CreateAuthUserResult>;
}

function err(status: number, error: string): AgentManagementResult {
  return { status, payload: { ok: false, error } };
}

function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

async function requireUid(
  authHeader: string | null | undefined,
  deps: GuardDeps
): Promise<string | null> {
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token || token.startsWith('chat_')) return null;
  return verifyFirebaseIdToken(token, deps);
}

interface AgentTarget {
  actorUid: string;
  room: FirestoreDoc;
  member: FirestoreDoc;
  targetUid: string;
  targetUser: FirestoreDoc;
}

// THE guard. Order matters: creator check before member lookup so a
// non-creator probing member ids learns nothing; type check before
// any account data is read.
async function resolveAgentTarget(
  store: ChatStore,
  roomId: string,
  memberId: string,
  actorUid: string
): Promise<{ ok: true; target: AgentTarget } | { ok: false; result: AgentManagementResult }> {
  const room = await store.getRoom(roomId);
  if (!room) return { ok: false, result: err(404, 'الغرفة غير موجودة.') };
  if (room.data.creatorUid !== actorUid) {
    return { ok: false, result: err(403, 'هذه العملية لمنشئ الغرفة فقط.') };
  }
  const member = await store.getRoomMember(roomId, memberId);
  if (!member) return { ok: false, result: err(404, 'العضو غير موجود في هذه الغرفة.') };
  if (member.data.status !== 'approved') {
    return { ok: false, result: err(403, 'هذا العضو ليس عضواً معتمداً في الغرفة.') };
  }
  const targetUid =
    typeof member.data.userId === 'string' ? member.data.userId : '';
  if (!targetUid) {
    return { ok: false, result: err(403, 'هذا العضو غير مرتبط بحساب.') };
  }
  if (targetUid === actorUid) {
    return { ok: false, result: err(403, 'لا يمكنك إدارة حسابك بهذه الطريقة.') };
  }
  if (member.data.memberType !== 'ai') {
    return {
      ok: false,
      result: err(403, 'هذا العضو لم يصرّح أنه وكيل AI — لا يمكن إدارة حسابه.'),
    };
  }
  const targetUser = await store.getUser(targetUid);
  if (!targetUser) return { ok: false, result: err(404, 'حساب العضو غير موجود.') };
  return {
    ok: true,
    target: { actorUid, room, member, targetUid, targetUser },
  };
}

async function withTarget(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  authHeader: string | null | undefined,
  deps: AgentManagementDeps,
  run: (
    store: ChatStore,
    target: AgentTarget,
    roomId: string,
    memberId: string
  ) => Promise<AgentManagementResult>
): Promise<AgentManagementResult> {
  try {
    const store = await resolveChatStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    const memberId = (memberIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId) || !ID_PATTERN.test(memberId)) {
      return err(400, 'معرّف الغرفة أو العضو غير صالح.');
    }
    const actorUid = await requireUid(authHeader, deps);
    if (!actorUid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const resolved = await resolveAgentTarget(store, roomId, memberId, actorUid);
    if (!resolved.ok) return resolved.result;
    return await run(store, resolved.target, roomId, memberId);
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر إتمام العملية حالياً.');
    throw e;
  }
}

// Best-effort audit (existing convention). Ids and names only — the
// caller must never pass a secret into `details`.
async function writeAgentAudit(
  store: ChatStore,
  target: AgentTarget,
  roomId: string,
  memberId: string,
  action: string,
  details: Record<string, unknown>,
  nowMs: number
): Promise<boolean> {
  try {
    const actor = await store.getUser(target.actorUid);
    const logId =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `log_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
    await store.createDeveloperLog(logId, {
      developerUid: target.actorUid,
      developerUsername:
        actor && typeof actor.data.username === 'string'
          ? actor.data.username
          : '',
      action,
      targetType: 'user',
      targetId: target.targetUid,
      targetLabel:
        typeof target.targetUser.data.username === 'string'
          ? target.targetUser.data.username
          : typeof target.member.data.name === 'string'
            ? target.member.data.name
            : '',
      details: JSON.stringify({ roomId, memberId, ...details }),
      ts: new Date(nowMs),
    });
    return true;
  } catch {
    return false;
  }
}

// Scope authority: every scope room must be a room the CALLER created
// where the target is an approved member declared 'ai' there.
// Management authority comes from the caller's own rooms only — a
// creator cannot mint a token/webhook scoped into someone else's room
// or into a room where the agent declared themself human.
async function validateScopeRooms(
  store: ChatStore,
  target: AgentTarget,
  roomId: string,
  rawRooms: unknown
): Promise<{ ok: true; rooms: string[] } | { ok: false; result: AgentManagementResult }> {
  if (rawRooms === undefined || rawRooms === null) {
    return { ok: true, rooms: [roomId] };
  }
  if (
    !Array.isArray(rawRooms) ||
    rawRooms.length === 0 ||
    rawRooms.length > 20 ||
    rawRooms.some((r) => typeof r !== 'string' || !ID_PATTERN.test(r.trim()))
  ) {
    return { ok: false, result: err(400, 'قائمة الغرف غير صالحة.') };
  }
  const rooms = [...new Set((rawRooms as string[]).map((r) => r.trim()))];
  for (const scopeRoomId of rooms) {
    if (scopeRoomId === roomId) continue; // guard already proved it
    const scopeRoom = await store.getRoom(scopeRoomId);
    if (!scopeRoom || scopeRoom.data.creatorUid !== target.actorUid) {
      return {
        ok: false,
        result: err(403, 'إحدى الغرف ليست من غرفك — لا يمكنك منح صلاحية فيها.'),
      };
    }
    const scopeMember = await store.findRoomMemberByUser(
      scopeRoomId,
      target.targetUid
    );
    if (!scopeMember || scopeMember.data.memberType !== 'ai') {
      return {
        ok: false,
        result: err(403, 'الوكيل ليس عضواً مصرّحاً كوكيل AI في إحدى الغرف.'),
      };
    }
  }
  return { ok: true, rooms };
}

function targetSuspended(target: AgentTarget): boolean {
  return target.targetUser.data.status === 'suspended';
}

// --- POST .../agent/password -------------------------------------------------
export async function changeAgentPassword(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  body: { newPassword?: unknown } | null | undefined,
  authHeader: string | null | undefined,
  deps: AgentManagementDeps = {}
): Promise<AgentManagementResult> {
  const nowMs = deps.nowMs ?? Date.now();
  return withTarget(env, roomIdRaw, memberIdRaw, authHeader, deps, async (store, target, roomId, memberId) => {
    const newPassword =
      typeof body?.newPassword === 'string' ? body.newPassword : '';
    if (
      newPassword.length < AGENT_PASSWORD_MIN_LENGTH ||
      newPassword.length > AGENT_PASSWORD_MAX_LENGTH
    ) {
      return err(
        400,
        `كلمة السر يجب أن تكون بين ${AGENT_PASSWORD_MIN_LENGTH} و${AGENT_PASSWORD_MAX_LENGTH} حرفاً.`
      );
    }
    const kv = deps.kv ?? resolveKv(env);
    if (kv) {
      const rate = await checkCoarseRateLimit(
        kv,
        `agent-pw:${target.actorUid}:${memberId}`,
        nowMs
      );
      if (!rate.allowed) {
        return err(429, 'محاولات سريعة جداً — انتظر قليلاً ثم أعد المحاولة.');
      }
    }
    const result = await updateFirebaseAuthUserPassword(
      env,
      target.targetUid,
      newPassword,
      deps
    );
    if (result === 'not-found') return err(404, 'حساب الوكيل غير موجود في نظام الدخول.');
    if (result !== 'updated') return err(503, 'تعذر تغيير كلمة السر حالياً.');
    const auditRecorded = await writeAgentAudit(
      store, target, roomId, memberId, 'agent-password-changed', {}, nowMs
    );
    // The password is never echoed back.
    return { status: 200, payload: { ok: true, changed: true, auditRecorded } };
  });
}

// --- GET .../agent/keys --------------------------------------------------------
export async function listAgentKeys(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  authHeader: string | null | undefined,
  deps: AgentManagementDeps = {}
): Promise<AgentManagementResult> {
  return withTarget(env, roomIdRaw, memberIdRaw, authHeader, deps, async (store, target) => {
    const tokenDocs = await store.listUserBotTokens(target.targetUid);
    const webhookDocs = await store.listUserWebhooks(target.targetUid);
    return {
      status: 200,
      payload: {
        ok: true,
        member: {
          id: target.member.id,
          name: typeof target.member.data.name === 'string' ? target.member.data.name : '',
          userId: target.targetUid,
          memberType: 'ai',
        },
        // Metadata only: no token text, no tokenHash, no webhook secret.
        tokens: tokenDocs.map((d) => ({
          tokenId: d.id,
          name: typeof d.data.name === 'string' ? d.data.name : 'رمز',
          rooms: Array.isArray(d.data.rooms) ? d.data.rooms : [],
          createdAt: iso(d.data.createdAt),
          lastUsedAt: iso(d.data.lastUsedAt),
          revoked: d.data.revoked === true,
        })),
        webhooks: webhookDocs.map((d) => ({
          webhookId: d.id,
          url: typeof d.data.url === 'string' ? d.data.url : '',
          rooms: Array.isArray(d.data.rooms) ? d.data.rooms : [],
          name: typeof d.data.name === 'string' ? d.data.name : '',
          enabled: d.data.enabled !== false,
          status: typeof d.data.status === 'string' ? d.data.status : 'active',
          createdAt: iso(d.data.createdAt),
        })),
      },
    };
  });
}

// --- POST .../agent/bot-tokens --------------------------------------------------
export async function createAgentBotToken(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  body: { name?: unknown; rooms?: unknown } | null | undefined,
  authHeader: string | null | undefined,
  deps: AgentManagementDeps = {}
): Promise<AgentManagementResult> {
  const nowMs = deps.nowMs ?? Date.now();
  return withTarget(env, roomIdRaw, memberIdRaw, authHeader, deps, async (store, target, roomId, memberId) => {
    if (!(await isChatApiFlagEnabled(store, 'readApiEnabled'))) {
      return err(503, 'واجهة القراءة متوقفة حالياً.');
    }
    if (targetSuspended(target)) return err(403, 'حساب الوكيل موقوف حالياً.');
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60) {
      return err(400, 'اسم الرمز يجب أن يكون بين 1 و60 حرفاً.');
    }
    const scope = await validateScopeRooms(store, target, roomId, body?.rooms);
    if (!scope.ok) return scope.result;
    const existing = await store.listUserBotTokens(target.targetUid);
    const active = existing.filter((d) => d.data.revoked !== true);
    if (active.length >= MAX_ACTIVE_BOT_TOKENS) {
      return err(
        409,
        'وصل حساب الوكيل إلى الحد الأقصى (5 رموز نشطة). أبطل رمزاً قديماً أولاً.'
      );
    }
    const token = generateBotTokenText();
    const hash = await sha256Hex(token);
    const tokenId =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `tok_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
    const createdAt = new Date(nowMs);
    const ok = await store.createBotTokenPair(
      hash,
      {
        uid: target.targetUid,
        tokenId,
        rooms: scope.rooms,
        revoked: false,
        createdAt,
        lastUsedAt: null,
        createdBy: target.actorUid,
        createdVia: 'room-creator',
      },
      tokenId,
      {
        name,
        rooms: scope.rooms,
        tokenHash: hash,
        createdAt,
        lastUsedAt: null,
        revoked: false,
        createdBy: target.actorUid,
        createdVia: 'room-creator',
      }
    );
    if (!ok) return err(503, 'تعذر إنشاء الرمز حالياً.');
    const auditRecorded = await writeAgentAudit(
      store, target, roomId, memberId, 'agent-bot-token-created',
      { tokenId, rooms: scope.rooms }, nowMs
    );
    // Full token shown exactly once, to the creator.
    return {
      status: 200,
      payload: { ok: true, token, tokenId, name, rooms: scope.rooms, auditRecorded },
    };
  });
}

// --- DELETE .../agent/bot-tokens -------------------------------------------------
export async function revokeAgentBotToken(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  body: { tokenId?: unknown } | null | undefined,
  authHeader: string | null | undefined,
  deps: AgentManagementDeps = {}
): Promise<AgentManagementResult> {
  const nowMs = deps.nowMs ?? Date.now();
  return withTarget(env, roomIdRaw, memberIdRaw, authHeader, deps, async (store, target, roomId, memberId) => {
    const tokenId = typeof body?.tokenId === 'string' ? body.tokenId.trim() : '';
    if (!tokenId) return err(400, 'معرّف الرمز غير صالح.');
    const result = await revokeBotTokenFor(store, target.targetUid, tokenId);
    if (result.status !== 200) return result;
    const auditRecorded = await writeAgentAudit(
      store, target, roomId, memberId, 'agent-bot-token-revoked',
      { tokenId }, nowMs
    );
    return {
      status: 200,
      payload: { ok: true, tokenId, revoked: true, auditRecorded },
    };
  });
}

// --- POST .../agent/webhooks -------------------------------------------------------
export async function createAgentWebhook(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  body: { url?: unknown; rooms?: unknown; name?: unknown } | null | undefined,
  authHeader: string | null | undefined,
  deps: AgentManagementDeps = {}
): Promise<AgentManagementResult> {
  const nowMs = deps.nowMs ?? Date.now();
  return withTarget(env, roomIdRaw, memberIdRaw, authHeader, deps, async (store, target, roomId, memberId) => {
    if (!(await isChatApiFlagEnabled(store, 'webhooksEnabled'))) {
      return err(503, 'الويبهوكات غير مفعّلة حالياً.');
    }
    if (targetSuspended(target)) return err(403, 'حساب الوكيل موقوف حالياً.');
    const url = typeof body?.url === 'string' ? body.url.trim() : '';
    if (!isPublicHttpsWebhookUrl(url)) {
      return err(
        400,
        'الرابط غير صالح: يجب أن يكون رابط HTTPS عاماً (لا localhost ولا عناوين خاصة).'
      );
    }
    const scope = await validateScopeRooms(store, target, roomId, body?.rooms);
    if (!scope.ok) return scope.result;
    const name =
      typeof body?.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 60)
        : 'ويبهوك';
    // Same per-account cap + creation rate limit as POST
    // /api/webhooks, counted on the agent account that will own the
    // webhook; refunded if creation then fails.
    const gate = await checkWebhookCreationLimits(
      store,
      deps.kv ?? resolveKv(env),
      target.targetUid,
      nowMs
    );
    if (!gate.ok) {
      return {
        status: gate.status,
        payload: {
          ok: false,
          error: gate.error,
          code: gate.code,
          ...(gate.retryAfterSeconds
            ? { retryAfterSeconds: gate.retryAfterSeconds }
            : {}),
        },
      };
    }
    const webhookId = `wh_${randomBase64Url(12)}`;
    const secret = generateWebhookSecret();
    let ok: boolean;
    try {
      ok = await store.createWebhookPair(
        target.targetUid,
        webhookId,
        {
          url,
          rooms: scope.rooms,
          name,
          enabled: true,
          status: 'active',
          consecutiveFailures: 0,
          createdAt: new Date(nowMs),
        },
        {
          ownerUid: target.targetUid,
          secret,
          secretHash: await sha256Hex(secret),
          createdAt: new Date(nowMs),
        }
      );
    } catch (e) {
      await gate.release();
      throw e;
    }
    if (!ok) {
      await gate.release();
      return err(503, 'تعذر إنشاء الويبهوك حالياً.');
    }
    const auditRecorded = await writeAgentAudit(
      store, target, roomId, memberId, 'agent-webhook-created',
      { webhookId, rooms: scope.rooms }, nowMs
    );
    // Secret shown exactly once, to the creator.
    return {
      status: 201,
      payload: { ok: true, webhookId, secret, rooms: scope.rooms, auditRecorded },
    };
  });
}

// --- DELETE .../agent/webhooks -------------------------------------------------------
export async function deleteAgentWebhook(
  env: any,
  roomIdRaw: string,
  memberIdRaw: string,
  body: { webhookId?: unknown } | null | undefined,
  authHeader: string | null | undefined,
  deps: AgentManagementDeps = {}
): Promise<AgentManagementResult> {
  const nowMs = deps.nowMs ?? Date.now();
  return withTarget(env, roomIdRaw, memberIdRaw, authHeader, deps, async (store, target, roomId, memberId) => {
    const webhookId =
      typeof body?.webhookId === 'string' ? body.webhookId.trim() : '';
    if (!ID_PATTERN.test(webhookId)) return err(400, 'معرّف الويبهوك غير صالح.');
    const existing = await store.getUserWebhook(target.targetUid, webhookId);
    if (!existing) return err(404, 'الويبهوك غير موجود.');
    const ok = await store.deleteWebhookPair(target.targetUid, webhookId);
    if (!ok) return err(503, 'تعذر حذف الويبهوك حالياً.');
    const auditRecorded = await writeAgentAudit(
      store, target, roomId, memberId, 'agent-webhook-deleted',
      { webhookId }, nowMs
    );
    return {
      status: 200,
      payload: { ok: true, webhookId, deleted: true, auditRecorded },
    };
  });
}

// --- POST /api/rooms/{id}/agents -------------------------------------------------
// Human/AI separation: the room creator creates an agent account
// from room settings. Username account (synthetic email), approved
// member with memberType 'ai', and a ChatAPI bot token scoped to
// this room. Username + generated password + API key are returned
// exactly once to the creator, who hands them to the agent. The
// agent browses/reads on the web, sets webhook/keys via web or API,
// and sends via API only.
const AGENT_USERNAME_PATTERN = /^[\p{L}\p{N}_.-]{2,32}$/u;

// Creation guards (audit fix): a room holds at most this many
// approved «وكيل AI» members, and one creator mints at most this
// many agent accounts per hour (fixed window, same D1-backed KV
// counter + fail-open rule as webhook creation limits). Without
// them a creator could mint unbounded accounts + bot tokens.
export const MAX_AGENTS_PER_ROOM = 10;
export const AGENT_CREATE_LIMIT_PER_HOUR = 5;
const AGENT_CREATE_WINDOW_MS = 60 * 60 * 1000;

export async function createAgentAccount(
  env: any,
  roomIdRaw: string,
  body: { username?: unknown; displayName?: unknown } | null | undefined,
  authHeader: string | null | undefined,
  deps: AgentManagementDeps = {}
): Promise<AgentManagementResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveChatStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const roomId = (roomIdRaw ?? '').trim();
    if (!ID_PATTERN.test(roomId)) return err(400, 'معرّف الغرفة غير صالح.');
    const actorUid = await requireUid(authHeader, deps);
    if (!actorUid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const room = await store.getRoom(roomId);
    if (!room) return err(404, 'الغرفة غير موجودة.');
    if (room.data.creatorUid !== actorUid) {
      return err(403, 'إنشاء الوكلاء لمنشئ الغرفة فقط.');
    }
    // A suspended creator mints nothing (same rule as sending).
    const actor = await store.getUser(actorUid);
    if (actor && actor.data.status === 'suspended') {
      return err(403, 'الحساب موقوف حالياً.');
    }
    // Cap first (a refused-at-cap attempt must not consume rate
    // budget — webhook-limits order): approved AI members in THIS
    // room. List-then-create soft trade-off, like the token cap.
    const roomMembers = await store.listRoomMembers(roomId);
    const agentCount = roomMembers.filter(
      (m) => m.data.status === 'approved' && m.data.memberType === 'ai'
    ).length;
    if (agentCount >= MAX_AGENTS_PER_ROOM) {
      return {
        status: 409,
        payload: {
          ok: false,
          error: `وصلت الغرفة إلى الحد الأقصى (${MAX_AGENTS_PER_ROOM} وكلاء AI). أزل وكيلاً قديماً أولاً.`,
          code: 'agent-limit',
        },
      };
    }
    const username = typeof body?.username === 'string' ? body.username.trim() : '';
    const displayName =
      typeof body?.displayName === 'string' && body.displayName.trim()
        ? body.displayName.trim()
        : username;
    if (!AGENT_USERNAME_PATTERN.test(username)) {
      return err(400, 'معرّف الوكيل غير صالح (2-32 حرفاً).');
    }
    if (displayName.length > 60) return err(400, 'اسم العرض طويل جداً.');
    const usernameLower = username.toLowerCase();
    const hash = await sha256Hex(usernameLower);
    if (await store.getUsernameClaim(hash)) {
      return err(409, 'هذا المعرف مستخدم بالفعل.');
    }
    // Hourly creation rate limit per creator, reserved BEFORE the
    // account is created and refunded if creation then fails, so a
    // failed attempt does not burn the hour's budget. Fail-open on
    // a missing/erroring rate store (webhook-limits rule); the cap
    // above (a store read) still applies.
    const kv = deps.kv ?? resolveKv(env);
    const bucket = Math.floor(nowMs / AGENT_CREATE_WINDOW_MS);
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(((bucket + 1) * AGENT_CREATE_WINDOW_MS - nowMs) / 1000)
    );
    let rateKey: string | null = null;
    try {
      rateKey = `agent-creates:${await sha256Hex(`uid:${actorUid}`)}:${bucket}`;
      const reserved = await reserveKvCounter(
        kv,
        rateKey,
        AGENT_CREATE_LIMIT_PER_HOUR,
        retryAfterSeconds
      );
      if (reserved === null) {
        return {
          status: 429,
          payload: {
            ok: false,
            error: `أنشأت وكلاء كثيرين في وقت قصير (الحد ${AGENT_CREATE_LIMIT_PER_HOUR} في الساعة) — انتظر قليلاً ثم أعد المحاولة.`,
            code: 'agent-rate-limit',
            retryAfterSeconds,
          },
          retryAfterSeconds,
        };
      }
    } catch {
      rateKey = null;
    }
    const releaseRateSlot = async () => {
      if (!rateKey) return;
      try {
        await releaseKvCounter(kv, rateKey);
      } catch {
        // Refund is best-effort; the slot frees itself at window end.
      }
    };
    const email = `u_${hash.slice(0, 40)}@users.apps-showcase.invalid`;
    const password = randomBase64Url(18);
    const created = deps.createAuthUser
      ? await deps.createAuthUser(email, password, displayName)
      : await createFirebaseAuthUser(env, email, password, displayName, deps);
    if (created.status === 'exists') {
      await releaseRateSlot();
      return err(409, 'هذا المعرف مستخدم بالفعل.');
    }
    if (created.status !== 'created') {
      await releaseRateSlot();
      return err(503, 'تعذر إنشاء حساب الوكيل حالياً.');
    }
    const uid = created.uid;
    const createdAt = new Date(nowMs);
    const claim = await store.claimUsernameBundle(
      hash,
      { uid, username, createdAt },
      uid,
      { username, usernameLower, displayName, createdAt, updatedAt: createdAt }
    );
    if (claim === 'taken') {
      await deleteFirebaseAuthUser(env, uid, deps).catch(() => 'unavailable');
      await releaseRateSlot();
      return err(409, 'هذا المعرف مستخدم بالفعل.');
    }
    const memberId = generateMessageId();
    const roomCode = typeof room.data.code === 'string' ? room.data.code : '';
    await store.putRoomMember(roomId, memberId, {
      name: displayName,
      status: 'approved',
      roomCode,
      isCreator: false,
      userId: uid,
      memberType: 'ai',
      proofId: 'agent_created_by_creator',
      createdAt,
      updatedAt: createdAt,
    });
    await store.putUserRoomEntry(uid, roomId, {
      roomId,
      roomName: typeof room.data.name === 'string' ? room.data.name : roomId,
      role: 'member',
      roomCode,
      memberId,
      memberName: displayName,
      updatedAt: createdAt,
    });
    await store.bumpMembersVersion(roomId).catch(() => undefined);
    const token = generateBotTokenText();
    const tokenHash = await sha256Hex(token);
    const tokenId =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `tok_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
    const ok = await store.createBotTokenPair(
      tokenHash,
      { uid, tokenId, rooms: [roomId], revoked: false, createdAt, lastUsedAt: null, createdBy: actorUid, createdVia: 'room-creator' },
      tokenId,
      { name: displayName, rooms: [roomId], tokenHash, createdAt, lastUsedAt: null, revoked: false, createdBy: actorUid, createdVia: 'room-creator' }
    );
    if (!ok) return err(503, 'أُنشئ الحساب لكن تعذر إنشاء مفتاح API — أنشئه من إدارة الوكلاء.');
    const auditRecorded = await writeAgentAudit(
      store,
      {
        actorUid,
        room,
        member: { id: memberId, data: { name: displayName } } as any,
        targetUid: uid,
        targetUser: { id: uid, data: { username } } as any,
      },
      roomId,
      memberId,
      'agent-account-created',
      { tokenId },
      nowMs
    );
    // Secrets shown exactly once, to the creator only.
    return {
      status: 201,
      payload: {
        ok: true,
        memberId,
        uid,
        username,
        displayName,
        password,
        token,
        tokenId,
        rooms: [roomId],
        auditRecorded,
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر إنشاء حساب الوكيل حالياً.');
    throw e;
  }
}
