// SPEC-DEVTOKENS-1.0.0 §3–§4 — developer-issued bot tokens: the
// developer (Ali) creates a bot token ON BEHALF of another user, lists
// that user's tokens (metadata only), and revokes any of them.
//
// The issued token is an ordinary token in the same two collections
// (botTokens/{sha256} + users/{targetUid}/botTokens/{tokenId}) with two
// extra audit fields (createdBy / createdVia='developer'), so it passes
// verifyCaller, the read path and the write path exactly like an
// owner-created token — no change to notify-guard, membership or the
// owner endpoints. The raw token text is returned exactly once, at
// creation, and is never stored, logged, or returned again.
import {
  generateBotTokenText,
  MAX_ACTIVE_BOT_TOKENS,
  revokeBotTokenFor,
  type BotTokenResult,
} from '../bot-tokens.ts';
import { asStore, isStoreError, type ChatStore } from './chat-store.ts';
import type { FirestoreRestDeps } from './firestore-rest.ts';
import { isApprovedMemberOrCreator } from './membership.ts';
import {
  isChatApiFlagEnabled,
  resolveChatStore,
  sha256Hex,
  verifyFirebaseIdToken,
  type GuardDeps,
} from './notify-guard.ts';

// Same constraints as validateUsernameInput in src/services/auth.ts
// (USERNAME_CONSTRAINTS: 2–32 chars, letters/digits/_ . -). Duplicated
// here because the server bundle cannot import the client auth module.
const USERNAME_PATTERN = /^[\p{L}\p{N}_.-]{2,32}$/u;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface DevBotTokenResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface DevBotTokenSummary {
  tokenId: string;
  name: string;
  rooms: string[];
  createdAt: string | null;
  lastUsedAt: string | null;
  revoked: boolean;
  createdBy?: string;
  createdVia?: string;
}

export function validateDevUsername(raw: string): {
  valid: boolean;
  username: string;
  usernameLower: string;
} {
  const username = raw.trim();
  const usernameLower = username.toLowerCase();
  if (
    username.length < 2 ||
    username.length > 32 ||
    !USERNAME_PATTERN.test(username)
  ) {
    return { valid: false, username, usernameLower };
  }
  return { valid: true, username, usernameLower };
}

async function requireIdTokenUid(
  authHeader: string | null | undefined,
  deps: GuardDeps
): Promise<string | null> {
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token || token.startsWith('chat_')) return null;
  return verifyFirebaseIdToken(token, deps);
}

function newDocId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tok_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
}

// §4.1 — server-side developer check, mirroring the rules'
// isDeveloper() (firestore.rules:30-36) and the client's
// isDeveloperSession (auth.ts:149-160) literally: the pinned
// platformConfig/developer doc must name this uid, the user doc must
// exist with isDeveloper === true, and a suspended developer is not a
// developer. A backend read failure throws FirestoreRestError (the
// caller answers 500, never a wrong 403). The developer uid is never
// hard-coded — it is read from the document at runtime.
export async function verifyDeveloperUid(
  storeOrRest: ChatStore | FirestoreRestDeps,
  uid: string
): Promise<{ ok: boolean; username: string | null }> {
  const store = asStore(storeOrRest);
  const doc = await store.getDeveloperConfig();
  if (!doc || doc.data.uid !== uid) return { ok: false, username: null };
  const user = await store.getUser(uid);
  if (
    !user ||
    user.data.isDeveloper !== true ||
    user.data.status === 'suspended'
  ) {
    return { ok: false, username: null };
  }
  return {
    ok: true,
    username:
      typeof user.data.username === 'string' ? user.data.username : null,
  };
}

export interface ResolvedTarget {
  uid: string;
  username: string;
  usernameLower: string;
  suspended: boolean;
}

// §4.2 — resolve the target by username through the public claim
// document usernames/{sha256(lowercased)} (the only lookup path —
// users/{uid} is owner-only for reads). Null when the claim is missing
// or the user doc is gone (a claim without a user doc is a known
// corrupt state; treated as not-found here, not repaired). The
// displayed username comes from the stored user doc, not the request.
export async function resolveTargetByUsername(
  storeOrRest: ChatStore | FirestoreRestDeps,
  rawUsername: string
): Promise<ResolvedTarget | null> {
  const { valid, username, usernameLower } = validateDevUsername(rawUsername);
  if (!valid) return null;
  const store = asStore(storeOrRest);
  const claim = await store.getUsernameClaim(await sha256Hex(usernameLower));
  const uid =
    claim && typeof claim.data.uid === 'string' ? claim.data.uid : null;
  if (!uid) return null;
  const user = await store.getUser(uid);
  if (!user) return null;
  return {
    uid,
    username:
      typeof user.data.username === 'string' ? user.data.username : username,
    usernameLower,
    suspended: user.data.status === 'suspended',
  };
}

// §4.5 — best-effort audit write to developerLogs. It must never break
// the operation: any failure (including a thrown backend error) is
// swallowed after one attempt. Carries ids and names only — never the
// raw token text and never the token hash.
async function writeDevAuditLog(
  store: ChatStore,
  entry: Record<string, unknown>
): Promise<void> {
  try {
    // SPEC-D1 D20 — the D1 store maps the audit entry to the
    // canonical developer_logs shape at write time; the Firestore
    // reference store writes it verbatim, as before.
    await store.createDeveloperLog(newDocId(), entry);
  } catch {
    // Audit is best-effort by design (SPEC §4.5).
  }
}

function toIso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? (value as unknown[]).filter((r): r is string => typeof r === 'string')
    : [];
}

// §3.1 — POST /api/dev/bot-tokens. Check order is pinned by the spec:
// service configured (503) <- readApiEnabled (503) <- body shape (400)
// <- caller identity (401) <- developer (403) <- target exists (400)
// <- target suspended (403) <- target room membership (403) <- 5-token
// cap (409) <- generate + store (503 on write failure). The developer
// check comes BEFORE target existence so a non-developer probing names
// always gets 403, never a 400 that leaks existence.
export async function createDevBotToken(
  env: any,
  body: { username?: unknown; name?: unknown; rooms?: unknown },
  authHeader: string | null | undefined,
  deps: GuardDeps = {}
): Promise<DevBotTokenResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  try {
    if (!(await isChatApiFlagEnabled(store, 'readApiEnabled'))) {
      return { status: 503, payload: { ok: false, error: 'واجهة القراءة متوقفة حالياً.' } };
    }
    const validated = validateDevUsername(
      typeof body?.username === 'string' ? body.username : ''
    );
    if (!validated.valid) {
      return { status: 400, payload: { ok: false, error: 'اسم المستخدم غير صالح.' } };
    }
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60) {
      return {
        status: 400,
        payload: { ok: false, error: 'اسم الرمز يجب أن يكون بين 1 و60 حرفاً.' },
      };
    }
    const rooms = asStringArray(body?.rooms);
    if (
      (Array.isArray(body?.rooms) && rooms.length !== body.rooms.length) ||
      rooms.length > 100 ||
      rooms.some((r) => !ID_PATTERN.test(r))
    ) {
      return { status: 400, payload: { ok: false, error: 'قائمة الغرف غير صالحة.' } };
    }
    const uid = await requireIdTokenUid(authHeader, deps);
    if (!uid) {
      return { status: 401, payload: { ok: false, error: 'يلزم تسجيل الدخول أولاً.' } };
    }
    const dev = await verifyDeveloperUid(store, uid);
    if (!dev.ok) {
      return { status: 403, payload: { ok: false, error: 'هذه العملية للمطوّر فقط.' } };
    }
    const target = await resolveTargetByUsername(store, validated.usernameLower);
    if (!target) {
      return { status: 400, payload: { ok: false, error: 'المستخدم غير موجود.' } };
    }
    if (target.suspended) {
      return { status: 403, payload: { ok: false, error: 'الحساب موقوف حالياً.' } };
    }
    // Scope authority is the TARGET's membership (§4.3) — the developer
    // need not be a member of the room, and may not grant a room the
    // target is not an approved member of.
    for (const roomId of rooms) {
      if (!(await isApprovedMemberOrCreator(store, roomId, target.uid))) {
        return {
          status: 403,
          payload: {
            ok: false,
            error: 'إحدى الغرف غير موجودة أو المستخدم ليس عضواً فيها.',
          },
        };
      }
    }
    const existing = await store.listUserBotTokens(target.uid);
    const active = existing.filter((d) => d.data.revoked !== true);
    if (active.length >= MAX_ACTIVE_BOT_TOKENS) {
      return {
        status: 409,
        payload: {
          ok: false,
          error:
            'وصل هذا الحساب إلى الحد الأقصى (5 رموز نشطة). أبطل رمزاً قديماً أولاً.',
        },
      };
    }

    const token = generateBotTokenText();
    const hash = await sha256Hex(token);
    const tokenId = newDocId();
    const createdAt = new Date(nowMs);
    const ok = await store.createBotTokenPair(
      hash,
      {
        uid: target.uid,
        tokenId,
        rooms,
        revoked: false,
        createdAt,
        lastUsedAt: null,
        createdBy: uid,
        createdVia: 'developer',
      },
      tokenId,
      {
        name,
        rooms,
        tokenHash: hash,
        createdAt,
        lastUsedAt: null,
        revoked: false,
        createdBy: uid,
        createdVia: 'developer',
      }
    );
    if (!ok) {
      return { status: 503, payload: { ok: false, error: 'تعذر إنشاء الرمز حالياً.' } };
    }
    await writeDevAuditLog(store, {
      action: 'dev-bot-token-created',
      developerUid: uid,
      developerUsername: dev.username,
      targetUid: target.uid,
      targetUsername: target.username,
      tokenId,
      rooms,
      createdAt,
    });
    // The raw token appears here and nowhere else. No tokenHash in the
    // response (the caller never needs the lookup key).
    return {
      status: 200,
      payload: {
        ok: true,
        token,
        tokenId,
        name,
        rooms,
        ownerUid: target.uid,
        ownerUsername: target.username,
        createdBy: uid,
      },
    };
  } catch (e) {
    // SPEC-FIX4 defect 6 — a failed backend read is a 500,
    // never a wrong 404/403. Only the backend failure is caught;
    // anything else propagates.
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر إنشاء الرمز حالياً.' },
      };
    }
    throw e;
  }
}

// §3.2 — GET /api/dev/bot-tokens?username=<username>. Metadata only:
// no raw token text, no tokenHash. Revoked tokens are listed with
// revoked: true. Not gated on any kill-switch (a metadata read, like
// the owner's client-side list). Developer check precedes target
// existence (no enumeration).
export async function listDevBotTokens(
  env: any,
  usernameRaw: string | null | undefined,
  authHeader: string | null | undefined,
  deps: GuardDeps = {}
): Promise<DevBotTokenResult> {
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  try {
    const validated = validateDevUsername(
      typeof usernameRaw === 'string' ? usernameRaw : ''
    );
    if (!validated.valid) {
      return { status: 400, payload: { ok: false, error: 'اسم المستخدم غير صالح.' } };
    }
    const uid = await requireIdTokenUid(authHeader, deps);
    if (!uid) {
      return { status: 401, payload: { ok: false, error: 'يلزم تسجيل الدخول أولاً.' } };
    }
    const dev = await verifyDeveloperUid(store, uid);
    if (!dev.ok) {
      return { status: 403, payload: { ok: false, error: 'هذه العملية للمطوّر فقط.' } };
    }
    const target = await resolveTargetByUsername(store, validated.usernameLower);
    if (!target) {
      return { status: 400, payload: { ok: false, error: 'المستخدم غير موجود.' } };
    }
    const docs = await store.listUserBotTokens(target.uid);
    const toMs = (v: unknown): number =>
      v instanceof Date ? v.getTime() : 0;
    docs.sort((a, b) => toMs(b.data.createdAt) - toMs(a.data.createdAt));
    const tokens: DevBotTokenSummary[] = docs.map((d) => {
      const createdBy =
        typeof d.data.createdBy === 'string' ? d.data.createdBy : undefined;
      const createdVia =
        typeof d.data.createdVia === 'string' ? d.data.createdVia : undefined;
      return {
        tokenId: d.id,
        name: typeof d.data.name === 'string' ? d.data.name : 'رمز',
        rooms: asStringArray(d.data.rooms),
        createdAt: toIso(d.data.createdAt),
        lastUsedAt: toIso(d.data.lastUsedAt),
        revoked: d.data.revoked === true,
        ...(createdBy ? { createdBy } : {}),
        ...(createdVia ? { createdVia } : {}),
      };
    });
    return {
      status: 200,
      payload: { ok: true, username: target.username, uid: target.uid, tokens },
    };
  } catch (e) {
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر تحميل الرموز حالياً.' },
      };
    }
    throw e;
  }
}

// §3.3 — DELETE /api/dev/bot-tokens. Revokes the token in both docs
// via the shared revokeBotTokenFor (ownerUid = target). Not gated on
// any kill-switch: revoking must always work, especially while the API
// is stopped. A failed patch answers 503, never a false 200.
export async function revokeDevBotToken(
  env: any,
  body: { username?: unknown; tokenId?: unknown },
  authHeader: string | null | undefined,
  deps: GuardDeps = {}
): Promise<DevBotTokenResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  try {
    const validated = validateDevUsername(
      typeof body?.username === 'string' ? body.username : ''
    );
    if (!validated.valid) {
      return { status: 400, payload: { ok: false, error: 'اسم المستخدم غير صالح.' } };
    }
    const tokenId = typeof body?.tokenId === 'string' ? body.tokenId.trim() : '';
    if (!tokenId) {
      return { status: 400, payload: { ok: false, error: 'معرّف الرمز غير صالح.' } };
    }
    const uid = await requireIdTokenUid(authHeader, deps);
    if (!uid) {
      return { status: 401, payload: { ok: false, error: 'يلزم تسجيل الدخول أولاً.' } };
    }
    const dev = await verifyDeveloperUid(store, uid);
    if (!dev.ok) {
      return { status: 403, payload: { ok: false, error: 'هذه العملية للمطوّر فقط.' } };
    }
    const target = await resolveTargetByUsername(store, validated.usernameLower);
    if (!target) {
      return { status: 400, payload: { ok: false, error: 'المستخدم غير موجود.' } };
    }
    const result: BotTokenResult = await revokeBotTokenFor(store, target.uid, tokenId);
    if (result.status !== 200) return result;
    await writeDevAuditLog(store, {
      action: 'dev-bot-token-revoked',
      developerUid: uid,
      developerUsername: dev.username,
      targetUid: target.uid,
      targetUsername: target.username,
      tokenId,
      createdAt: new Date(nowMs),
    });
    return {
      status: 200,
      payload: { ok: true, username: target.username, tokenId, revoked: true },
    };
  } catch (e) {
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر إبطال الرمز حالياً.' },
      };
    }
    throw e;
  }
}
