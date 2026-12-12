// SPEC-NOTIF-1.0.0 §7 (_lib/notify-guard.ts) + SPEC-CHATAPI-1.0.0 §3.2/§8:
// caller verification for the server functions — Firebase ID token
// (JWKS) or the static bot token (SHA-256 lookup), the coarse KV rate
// limit (§3.3: no per-request KV write), and the platformConfig/chatapi
// kill-switches (start false, fail closed).
import type { FirestoreRestDeps } from './firestore-rest.ts';
import { getServiceAccountAccessToken, parseServiceAccount } from './service-account.ts';
// SPEC-D1-1.0.0 §6 — the chat data seam. Handlers resolve a ChatStore
// (D1 when env.CHAT_DB is bound, else the Firestore reference store);
// the old rest-based helpers below accept either shape via asStore().
import { asStore, type ChatStore } from './chat-store.ts';
import { D1ChatStore } from './d1-store.ts';
import { FirestoreChatStore } from './firestore-store.ts';
import { getD1Binding, type D1DatabaseLike } from './d1.ts';

export interface CallerIdentity {
  uid: string;
  kind: 'bot-token' | 'id-token';
  // Bot-token scope only: the rooms this token may read. ID-token
  // callers have no token scope (membership is checked live).
  tokenRooms?: string[];
  tokenId?: string;
  tokenHash?: string;
  tokenLastUsedAt?: Date | null;
  // Human/AI separation: how this ID-token caller signed in
  // ('google.com' = human, 'password' = username/agent account).
  signInProvider?: string | null;
  email?: string | null;
}

export interface GuardDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number;
  projectId?: string;
  // Test seam: map a raw ID token to a uid without JWKS.
  verifyIdToken?: (idToken: string) => Promise<string | null>;
  // Test seam: map a raw ID token to its verified claims (uid +
  // auth_time) without JWKS. Sensitive actions that require a fresh
  // sign-in read auth_time from here; the plain verifyIdToken seam
  // cannot prove freshness, so it yields authTimeSec: null there.
  verifyIdTokenClaims?: (
    idToken: string
  ) => Promise<IdTokenClaims | null>;
  // Test seam: pre-resolved access token (skips the service-account exchange).
  accessToken?: string;
  kv?: any;
  // SPEC-D1: test seam / explicit override — a ready ChatStore wins
  // over every other resolution step.
  store?: ChatStore;
  // SPEC-D1: a D1 binding supplied directly (tests / local dev shim).
  d1?: D1DatabaseLike;
}

function base64UrlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Verified Firebase ID-token claims the server acts on. authTimeSec
// is the token's `auth_time` claim (epoch seconds of the last actual
// sign-in — a token refresh does NOT move it), or null when the
// token carries no numeric auth_time.
export interface IdTokenClaims {
  uid: string;
  authTimeSec: number | null;
  signInProvider?: string | null;
  email?: string | null;
}

async function verifyJwtRs256(
  token: string,
  jwks: any,
  audience: string,
  nowMs: number
): Promise<IdTokenClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, signatureB64] = parts;
  let header: any;
  let payload: any;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)));
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64)));
  } catch {
    return null;
  }
  const keyData = (jwks?.keys ?? []).find((k: any) => k.kid === header.kid);
  if (!keyData || keyData.kty !== 'RSA') return null;
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      keyData,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      base64UrlDecode(signatureB64).buffer as ArrayBuffer,
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    );
    if (!ok) return null;
  } catch {
    return null;
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
  if (payload.aud !== audience) return null;
  // SPEC-FIX1-1.0.0 defect 2 — the old check
  // `payload.iss.endsWith('securetoken.google.com')` rejected EVERY
  // real Firebase ID token: real tokens carry
  // iss = https://securetoken.google.com/<projectId>, which does not
  // END with the bare host. Firebase's own check (Admin SDK) is an
  // exact match against the issuer for this project, so a missing or
  // foreign iss is rejected too.
  if (payload.iss !== `https://securetoken.google.com/${audience}`) {
    return null;
  }
  if (typeof payload.sub !== 'string' || !payload.sub) return null;
  return {
    uid: payload.sub,
    authTimeSec:
      typeof payload.auth_time === 'number' &&
      Number.isFinite(payload.auth_time)
        ? payload.auth_time
        : null,
    signInProvider:
      typeof payload.firebase?.sign_in_provider === 'string'
        ? payload.firebase.sign_in_provider
        : null,
    email: typeof payload.email === 'string' ? payload.email : null,
  };
}

export async function verifyFirebaseIdTokenClaims(
  idToken: string,
  deps: GuardDeps = {}
): Promise<IdTokenClaims | null> {
  if (deps.verifyIdTokenClaims) return deps.verifyIdTokenClaims(idToken);
  if (deps.verifyIdToken) {
    const uid = await deps.verifyIdToken(idToken);
    // The uid-only seam proves identity, never sign-in freshness.
    return uid ? { uid, authTimeSec: null, signInProvider: null, email: null } : null;
  }
  const projectId =
    deps.projectId ?? parseServiceAccount({ FCM_SERVICE_ACCOUNT_JSON: '' })?.projectId;
  // The Firebase project id is public in the client config; fall back to
  // the well-known project id from the repo when no env is present.
  const audience = projectId ?? 'gen-lang-client-0307978632';
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const res = await fetchImpl(
      'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
    );
    if (!res.ok) return null;
    const jwks = await res.json();
    return verifyJwtRs256(idToken, jwks, audience, deps.nowMs ?? Date.now());
  } catch {
    return null;
  }
}

export async function verifyFirebaseIdToken(
  idToken: string,
  deps: GuardDeps = {}
): Promise<string | null> {
  const claims = await verifyFirebaseIdTokenClaims(idToken, deps);
  return claims?.uid ?? null;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface BotTokenRecord {
  uid: string;
  tokenId: string;
  rooms: string[];
  revoked: boolean;
  lastUsedAt?: Date | null;
}

export function restDepsFor(
  env: any,
  deps: GuardDeps
): FirestoreRestDeps | null {
  const sa = parseServiceAccount(env);
  if (!sa && !deps.accessToken) return null;
  return {
    fetchImpl: deps.fetchImpl,
    accessToken: deps.accessToken ?? '',
    projectId: sa?.projectId ?? deps.projectId ?? 'gen-lang-client-0307978632',
    // SPEC-FIX1-1.0.0 defect 1 — env override for the named database;
    // undefined here means the named-database default in firestore-rest.
    // REVIEW-FIX1 nit 2: `||` (not `??`) so an empty-string env var is
    // treated as unset instead of building `databases//documents/...`.
    databaseId: env?.FIRESTORE_DATABASE_ID || undefined,
  };
}

// Resolve a service-account access token for the REST calls (or use the
// injected test token). Null when no service account is configured.
export async function resolveRestDeps(
  env: any,
  deps: GuardDeps
): Promise<FirestoreRestDeps | null> {
  if (deps.accessToken) {
    return {
      fetchImpl: deps.fetchImpl,
      accessToken: deps.accessToken,
      projectId:
        parseServiceAccount(env)?.projectId ??
        deps.projectId ??
        'gen-lang-client-0307978632',
      // REVIEW-FIX1 nit 2: `||` so an empty-string env var is unset.
      databaseId: env?.FIRESTORE_DATABASE_ID || undefined,
    };
  }
  const token = await getServiceAccountAccessToken(env, {
    fetchImpl: deps.fetchImpl,
    nowMs: deps.nowMs,
  });
  if (!token) return null;
  return {
    fetchImpl: deps.fetchImpl,
    accessToken: token,
    projectId:
      parseServiceAccount(env)?.projectId ??
      deps.projectId ??
      'gen-lang-client-0307978632',
    // REVIEW-FIX1 nit 2: `||` so an empty-string env var is unset.
    databaseId: env?.FIRESTORE_DATABASE_ID || undefined,
  };
}

// SPEC-D1-1.0.0 §6 — resolve the chat data store for a request.
// Precedence: an injected store (tests) -> an explicit / bound D1
// database (production env.CHAT_DB, local sqlite shim) -> null (the
// handler answers 503, same fail-closed rule as before).
// B3 (fix round D1-1.0.1, spec D13/D17): the Firestore fallback that
// used to sit here is GONE from the default path — a missing binding
// used to silently serve Firestore (stale archive after cutover),
// masking exactly the cutover's biggest risk (D-S0-1). The fallback
// survives ONLY behind the explicit, temporary env flag
// CHAT_ALLOW_FIRESTORE_FALLBACK=1, so the contract tests can still
// drive the Firestore reference store. The cutover checklist requires
// the flag OFF/absent in every deployed environment; a missing
// binding with the flag off is a loud 503.
export async function resolveChatStore(
  env: any,
  deps: GuardDeps
): Promise<ChatStore | null> {
  if (deps.store) return deps.store;
  const d1 = deps.d1 ?? getD1Binding(env);
  if (d1) return new D1ChatStore(d1);
  if (env?.CHAT_ALLOW_FIRESTORE_FALLBACK === '1') {
    const rest = await resolveRestDeps(env, deps);
    if (!rest) return null;
    return new FirestoreChatStore(rest);
  }
  return null;
}

export async function verifyBotToken(
  token: string,
  storeOrRest: ChatStore | FirestoreRestDeps
): Promise<BotTokenRecord | null> {
  const hash = await sha256Hex(token);
  const doc = await asStore(storeOrRest).getBotTokenByHash(hash);
  if (!doc) return null;
  const data = doc.data;
  if (data.revoked === true) return null;
  if (typeof data.uid !== 'string' || !data.uid) return null;
  const rooms = Array.isArray(data.rooms)
    ? (data.rooms as unknown[]).filter((r): r is string => typeof r === 'string')
    : [];
  return {
    uid: data.uid,
    tokenId: typeof data.tokenId === 'string' ? data.tokenId : doc.id,
    rooms,
    revoked: false,
    lastUsedAt: data.lastUsedAt instanceof Date ? data.lastUsedAt : null,
  };
}

// Authorization: Bearer <bot-token (chat_...) | Firebase ID token>.
// Bot tokens are identified by the `chat_` prefix (SPEC §9 F1).
export async function verifyCaller(
  authHeader: string | null | undefined,
  env: any,
  deps: GuardDeps = {}
): Promise<CallerIdentity | null> {
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  if (token.startsWith('chat_')) {
    const store = await resolveChatStore(env, deps);
    if (!store) return null;
    const record = await verifyBotToken(token, store);
    if (!record) return null;
    return {
      uid: record.uid,
      kind: 'bot-token',
      tokenRooms: record.rooms,
      tokenId: record.tokenId,
      tokenHash: await sha256Hex(token),
      tokenLastUsedAt: record.lastUsedAt ?? null,
    };
  }
  const claims = await verifyFirebaseIdTokenClaims(token, deps);
  if (!claims) return null;
  return {
    uid: claims.uid,
    kind: 'id-token',
    signInProvider: claims.signInProvider ?? null,
    email: claims.email ?? null,
  };
}

// SPEC §3.3 — a request sooner than 2s after the last allowed one is
// rejected (429) with no store write. The timestamp is re-written on
// EVERY allowed request: the old 30-min rewrite cadence (from when
// VISITS_KV writes were 1,000/day) left `last` stale, so the 2s check
// only bit for 2s after each 30-min write and requests were then
// unlimited for ~30 min. The store is D1-backed now (kv-d1.ts), so a
// write per allowed request is cheap and the spacing really holds.
// SPEC-ROOMMSGS-1.0.0 §3.1 — FAIL-OPEN: the limiter is a soft abuse
// guard, not a security boundary (callers are already authenticated +
// membership-checked before it). Any KV exception (including the
// free-tier write-quota error, code 10048) returns allowed:true, so a
// KV outage can never brick reads/sends for every user. The real
// limits still bite when KV works.
export async function checkCoarseRateLimit(
  kv: any,
  key: string,
  nowMs: number,
  opts?: { burst?: number }
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  try {
    if (!kv || typeof kv.get !== 'function') {
      return { allowed: false, retryAfterSeconds: 0 };
    }
    // Fixed 2s window with a small burst allowance. Default burst 1 =
    // strict 2s spacing (sends, join/code checks). The read path
    // passes burst 2: one poll tick legitimately makes two reads
    // back-to-back (cursor poll + full refetch after a 400 dead
    // cursor or a messagesVersion change), and a strict limiter
    // 429s that recovery refetch.
    const burst = Math.max(1, Math.floor(opts?.burst ?? 1));
    const stored = await kv.get(key);
    let windowStart = 0;
    let count = 0;
    if (stored) {
      if (stored.startsWith('{')) {
        const parsed = JSON.parse(stored);
        windowStart = Number(parsed?.t) || 0;
        count = Number(parsed?.c) || 0;
      } else {
        // Legacy plain-timestamp value = one request in its window.
        windowStart = Number(stored) || 0;
        count = windowStart ? 1 : 0;
      }
    }
    const elapsed = nowMs - windowStart;
    // A future timestamp (clock skew / bad value) must not block:
    // only a window genuinely still open can reject.
    if (windowStart && elapsed >= 0 && elapsed < 2000) {
      if (count >= burst) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((2000 - elapsed) / 1000)),
        };
      }
      if (typeof kv.put === 'function') {
        await kv.put(key, JSON.stringify({ t: windowStart, c: count + 1 }));
      }
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (typeof kv.put === 'function') {
      await kv.put(key, JSON.stringify({ t: nowMs, c: 1 }));
    }
    return { allowed: true, retryAfterSeconds: 0 };
  } catch {
    // SPEC-ROOMMSGS-1.0.0 §3.1 — fail open on ANY KV error.
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

// Kill-switches live in platformConfig/chatapi (SPEC §8). Missing doc or
// missing flag = OFF (fail closed). `flag` is 'readApiEnabled',
// 'webhooksEnabled', 'writeApiEnabled' (SPEC-WRITEAPI §10),
// 'pushEnabled' (SPEC-NOTIF-1.1.0 §9 F5) or 'typingEnabled'
// (SPEC-TYPING-1.0.0 §6 — the typing indicator kill-switch).
export async function isChatApiFlagEnabled(
  storeOrRest: ChatStore | FirestoreRestDeps,
  flag:
    | 'readApiEnabled'
    | 'webhooksEnabled'
    | 'writeApiEnabled'
    | 'pushEnabled'
    | 'typingEnabled'
): Promise<boolean> {
  const doc = await asStore(storeOrRest).getPlatformConfig();
  if (!doc) return false;
  return doc.data[flag] === true;
}

// Global daily message limit (Ali, 2026-12-12): ONE limit for every
// sender, set by the developer in the dashboard, stored beside the
// kill-switches in platformConfig/chatapi as dailyMessageLimit +
// dailyLimitExemptUids. Default 1000 when unset/invalid. Exempt
// accounts (by uid, so all their bot tokens too) have no daily cap.
// The 2 s interval and 20/minute burst limits still apply to all.
export const DEFAULT_DAILY_MESSAGE_LIMIT = 2000;
export const MAX_DAILY_MESSAGE_LIMIT = 100000;

export interface DailyMessageLimitConfig {
  limit: number;
  exemptUids: string[];
}

export function parseDailyMessageLimitConfig(
  data: Record<string, unknown> | null | undefined
): DailyMessageLimitConfig {
  const raw = data?.roomDailyBudget;
  const limit =
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= MAX_DAILY_MESSAGE_LIMIT
      ? raw
      : DEFAULT_DAILY_MESSAGE_LIMIT;
  const exemptUids = Array.isArray(data?.dailyLimitExemptUids)
    ? [
        ...new Set(
          (data.dailyLimitExemptUids as unknown[]).filter(
            (x): x is string => typeof x === 'string' && x.length > 0
          )
        ),
      ]
    : [];
  return { limit, exemptUids };
}

// Effective budget for one room: the developer's per-room override
// (rooms.daily_budget, migration 0017) when valid, else the global.
export function resolveRoomDailyBudget(
  roomData: Record<string, unknown> | null | undefined,
  globalLimit: number
): number {
  const raw = roomData?.dailyBudget;
  return typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= MAX_DAILY_MESSAGE_LIMIT
    ? raw
    : globalLimit;
}

export async function getDailyMessageLimitConfig(
  storeOrRest: ChatStore | FirestoreRestDeps
): Promise<DailyMessageLimitConfig> {
  try {
    const doc = await asStore(storeOrRest).getPlatformConfig();
    return parseDailyMessageLimitConfig(doc?.data);
  } catch {
    // Config unreadable: default limit, nobody exempt — never brick
    // sends over a config read.
    return { limit: DEFAULT_DAILY_MESSAGE_LIMIT, exemptUids: [] };
  }
}
