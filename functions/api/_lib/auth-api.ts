// SPEC-D1-1.0.0 §6.3 — auth endpoints the client migration needs
// (D6/D7): username claim + resolution and the single-session check /
// rotate. Firebase Auth itself stays (the account is created
// client-side first); only the claim + session rows move to D1.
import { isStoreError } from './chat-store.ts';
import {
  checkCoarseRateLimit,
  resolveChatStore,
  sha256Hex,
  verifyFirebaseIdToken,
  type GuardDeps,
} from './notify-guard.ts';
import { randomBase64Url } from './rooms-api.ts';
import { resolveKv } from './kv-d1.ts';

const USERNAME_PATTERN = /^[\p{L}\p{N}_.-]{2,32}$/u;

export interface AuthApiResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface AuthApiDeps extends GuardDeps {
  kv?: any;
  // S7: the caller's IP (cf-connecting-ip, else x-forwarded-for first
  // value), for the resolve-username rate limit. Absent on direct
  // calls without edge headers — the limit then falls back to the
  // legacy per-username key.
  callerIp?: string;
}

function err(status: number, error: string): AuthApiResult {
  return { status, payload: { ok: false, error } };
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

function validateUsername(raw: string): {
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

// --- POST /api/auth/claim-username -------------------------------------------------
export async function claimUsername(
  env: any,
  body: Record<string, unknown> | null | undefined,
  authHeader: string | null | undefined,
  deps: AuthApiDeps = {}
): Promise<AuthApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveChatStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const { valid, username, usernameLower } = validateUsername(
      typeof body?.username === 'string' ? body.username : ''
    );
    if (!valid) return err(400, 'اسم المستخدم غير صالح.');
    const hash = await sha256Hex(usernameLower);
    const createdAt = new Date(nowMs);
    const result = await store.claimUsernameBundle(
      hash,
      { uid, username, createdAt },
      uid,
      {
        username,
        usernameLower,
        displayName: username,
        createdAt,
        updatedAt: createdAt,
      }
    );
    if (result === 'taken') {
      return err(409, 'اسم المستخدم مستخدم بالفعل.');
    }
    return { status: 200, payload: { ok: true, username, uid } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر حجز اسم المستخدم حالياً.');
    throw e;
  }
}

// --- GET /api/auth/resolve-username ---------------------------------------------------
export async function resolveUsername(
  env: any,
  usernameRaw: string | null | undefined,
  deps: AuthApiDeps = {}
): Promise<AuthApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveChatStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const { valid, usernameLower } = validateUsername(
      typeof usernameRaw === 'string' ? usernameRaw : ''
    );
    if (!valid) return err(400, 'اسم المستخدم غير صالح.');
    // Public endpoint — coarse KV rate limit, same 2 s shape as the
    // read API (never a per-request KV write counter).
    // S7 (fix round D1-1.0.1): the key is per-CALLER, not per
    // username — a per-username key lets one caller enumerate
    // unlimited distinct usernames while blocking everyone else from
    // checking one popular name. Same shape as the read API's
    // lastpoll:<caller-hash> (ip: hashed, never stored raw).
    const kv = deps.kv ?? resolveKv(env);
    if (kv) {
      const rateKey = deps.callerIp
        ? `resolve-username:${await sha256Hex(`ip:${deps.callerIp.trim()}`)}`
        : `resolve-username:${await sha256Hex(usernameLower)}`;
      const rate = await checkCoarseRateLimit(kv, rateKey, nowMs);
      if (!rate.allowed) {
        return {
          status: 429,
          payload: { ok: false, error: 'فحص سريع جداً — انتظر قليلاً ثم أعد المحاولة.' },
        };
      }
    }
    const claim = await store.getUsernameClaim(await sha256Hex(usernameLower));
    if (!claim || typeof claim.data.uid !== 'string') {
      return { status: 200, payload: { ok: true, exists: false } };
    }
    return {
      status: 200,
      payload: { ok: true, exists: true, uid: claim.data.uid },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر التحقق من اسم المستخدم حالياً.');
    throw e;
  }
}

// --- GET /api/auth/session --------------------------------------------------------------
export async function getAuthSession(
  env: any,
  authHeader: string | null | undefined,
  deps: AuthApiDeps = {}
): Promise<AuthApiResult> {
  try {
    const store = await resolveChatStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const user = await store.getUser(uid);
    const activeSessionId =
      user && typeof user.data.activeSessionId === 'string'
        ? user.data.activeSessionId
        : null;
    return { status: 200, payload: { ok: true, activeSessionId } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تحميل الجلسة حالياً.');
    throw e;
  }
}

// --- POST /api/auth/session -----------------------------------------------------------------
export async function rotateAuthSession(
  env: any,
  authHeader: string | null | undefined,
  deps: AuthApiDeps = {}
): Promise<AuthApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveChatStore(env, deps);
    if (!store) return err(503, 'الخدمة غير مهيأة حالياً.');
    const uid = await requireUid(authHeader, deps);
    if (!uid) return err(401, 'يلزم تسجيل الدخول أولاً.');
    const user = await store.getUser(uid);
    if (!user) return err(404, 'الحساب غير موجود.');
    // Same 16–128 length rule as the client rotateAccountSession.
    const activeSessionId = randomBase64Url(24);
    const ok = await store.patchUser(uid, {
      activeSessionId,
      updatedAt: new Date(nowMs),
    });
    if (!ok) return err(503, 'تعذر تدوير الجلسة حالياً.');
    return { status: 200, payload: { ok: true, activeSessionId } };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر تدوير الجلسة حالياً.');
    throw e;
  }
}
