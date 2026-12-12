// SPEC-CHATAPI-1.0.0 §3.2 / SPEC-NOTIF-1.0.0 §3.2 — shared service-account
// plumbing (Q7: created by the parent via the Firebase console; the code
// reads credentials ONLY from the Cloudflare env var
// FCM_SERVICE_ACCOUNT_JSON, never from code, repo or chat). Tests run
// with mocks — no real credentials anywhere in this tree.
export interface ServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export function parseServiceAccount(env: any): ServiceAccount | null {
  return parseServiceAccountDetailed(env).account;
}

// SPEC-DELUSER-FIX2 §5 slice 3 — the detailed parse: the caller must
// be able to tell "no service account configured" (sa_missing) from
// "configured but unusable" (sa_parse), so the next diagnosis does
// not guess. No secret material ever leaves in the reason.
export type ServiceAccountReason = 'sa_missing' | 'sa_parse' | 'sa_exchange';

export function parseServiceAccountDetailed(env: any): {
  account: ServiceAccount | null;
  reason: 'sa_missing' | 'sa_parse' | null;
} {
  const raw = env?.FCM_SERVICE_ACCOUNT_JSON;
  if (typeof raw !== 'string' || !raw.trim()) {
    return { account: null, reason: 'sa_missing' };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const projectId = parsed.project_id;
    const clientEmail = parsed.client_email;
    const privateKey = parsed.private_key;
    if (
      typeof projectId !== 'string' ||
      !projectId ||
      typeof clientEmail !== 'string' ||
      !clientEmail ||
      typeof privateKey !== 'string' ||
      !privateKey.includes('BEGIN PRIVATE KEY')
    ) {
      return { account: null, reason: 'sa_parse' };
    }
    return {
      account: { projectId, clientEmail, privateKey },
      reason: null,
    };
  } catch {
    return { account: null, reason: 'sa_parse' };
  }
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDer(pem: string): ArrayBuffer {
  const body = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer as ArrayBuffer;
}

export interface JwtSigner {
  (headerPayload: string, privateKey: string): Promise<string>;
}

export async function defaultSignJwt(
  headerPayload: string,
  privateKey: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(privateKey),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(headerPayload)
  );
  return base64UrlEncode(new Uint8Array(signature));
}

export async function createServiceAccountJwt(
  sa: ServiceAccount,
  nowMs: number,
  signJwt: JwtSigner = defaultSignJwt
): Promise<string> {
  const header = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  );
  const iat = Math.floor(nowMs / 1000);
  const payload = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({
        iss: sa.clientEmail,
        sub: sa.clientEmail,
        aud: 'https://oauth2.googleapis.com/token',
        // SPEC-DELUSER-1.0.0 §5 — the Identity Toolkit scope was
        // verified against the official Google Identity Platform docs
        // (Context7 /websites/cloud_google_identity-platform,
        // docs.cloud.google.com/identity-platform/docs/reference/rpc/
        // google.cloud.identitytoolkit.v1 — DeleteAccount requires one
        // of `identitytoolkit` or `cloud-platform`; the narrower
        // identitytoolkit scope is used). Without it the
        // accounts:delete call 403s.
        scope:
          'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/identitytoolkit',
        iat,
        exp: iat + 3600,
      })
    )
  );
  const headerPayload = `${header}.${payload}`;
  const signature = await signJwt(headerPayload, sa.privateKey);
  return `${headerPayload}.${signature}`;
}

export interface AccessTokenDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number;
  signJwt?: JwtSigner;
  // Test seam / pre-resolved token: when set, the exchange is skipped
  // and this token is used directly (deleteDevUser pre-flights the
  // exchange, then hands the token to deleteFirebaseAuthUser).
  accessToken?: string;
  // SPEC-DELUSER-FIX2 §5 slice 3 — per-call deadline for the Google
  // exchange (default 10_000 ms). Tests pass a short value; production
  // callers leave the default.
  timeoutMs?: number;
}

// SPEC-DELUSER-FIX2 §5 slice 3 — fetch with a hard deadline. The
// signal (AbortSignal.timeout: MDN Baseline Widely Available — Chrome
// 103+, Firefox 100, Safari 16, and Web Workers; the repo already
// uses it in functions/api/_lib/latest.ts) cancels the in-flight
// request; the race is what guarantees the caller settles even if the
// fetch implementation ignores the signal. A timeout rejects with a
// plain Error('fetch-timeout') — callers map it to their reason code.
async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: Record<string, unknown>,
  timeoutMs: number
): Promise<any> {
  const signal =
    typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('fetch-timeout')), timeoutMs);
  });
  // The race below subscribes to the deadline, so this only silences
  // the rejection if the fetch wins first.
  deadline.catch(() => {});
  try {
    return await Promise.race([
      fetchImpl(url, { ...init, ...(signal ? { signal } : {}) }),
      deadline,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface ServiceAccountTokenResult {
  token: string | null;
  reason: ServiceAccountReason | null;
}

// Exchange the service-account JWT for a short-lived OAuth2 access token.
// Returns null when no service account is configured or the exchange fails
// (callers fail closed — no Firestore/FCM access without it).
export async function getServiceAccountAccessToken(
  env: any,
  deps: AccessTokenDeps = {}
): Promise<string | null> {
  return (await getServiceAccountAccessTokenDetailed(env, deps)).token;
}

// SPEC-DELUSER-FIX2 §5 slice 3 — the detailed exchange: the reason
// distinguishes sa_missing / sa_parse / sa_exchange so the caller can
// return a 503 WITH a code and write an audit entry. The old
// bare-null function above stays as a thin wrapper (notify-guard's FCM
// path still uses it).
export async function getServiceAccountAccessTokenDetailed(
  env: any,
  deps: AccessTokenDeps = {}
): Promise<ServiceAccountTokenResult> {
  const { account: sa, reason } = parseServiceAccountDetailed(env);
  if (!sa) return { token: null, reason };
  const timeoutMs = deps.timeoutMs ?? 10_000;
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const jwt = await createServiceAccountJwt(
      sa,
      deps.nowMs ?? Date.now(),
      deps.signJwt
    );
    const res = await fetchWithTimeout(
      fetchImpl,
      'https://oauth2.googleapis.com/token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: jwt,
        }).toString(),
      },
      timeoutMs
    );
    if (!res.ok) return { token: null, reason: 'sa_exchange' };
    const data = (await res.json()) as { access_token?: unknown };
    return typeof data.access_token === 'string'
      ? { token: data.access_token, reason: null }
      : { token: null, reason: 'sa_exchange' };
  } catch {
    return { token: null, reason: 'sa_exchange' };
  }
}

export type DeleteAuthUserResult = 'deleted' | 'not-found' | 'unavailable';

// SPEC-DELUSER-1.0.0 §5 — delete a Firebase Auth user via the Identity
// Toolkit REST API, with the EXISTING service account
// (FCM_SERVICE_ACCOUNT_JSON). Never a second key: the fix for a live
// 403 is a role grant (firebaseauth.users.delete) on that same service
// account, not a new key.
// Outcomes: 'deleted' (200), 'not-found' (USER_NOT_FOUND — idempotent
// success, the Auth user is already gone), 'unavailable' (anything
// else: no service account, token exchange failed, network, 403, 5xx).
// The error code is read from the standard Google JSON error shape
// `{error:{code, message}}` — "Obtain the error code from the `message`
// field" (docs.cloud.google.com/identity-platform/docs/use-rest-api);
// the `errors[].message` entries are checked too, for the same shape.
// deps carries the same injectable seams as AccessTokenDeps so tests
// run with mocks and no real credentials anywhere in the tree.
export async function deleteFirebaseAuthUser(
  env: any,
  uid: string,
  deps: AccessTokenDeps = {}
): Promise<DeleteAuthUserResult> {
  const sa = parseServiceAccount(env);
  if (!sa) return 'unavailable';
  const token =
    deps.accessToken ??
    (await getServiceAccountAccessTokenDetailed(env, deps)).token;
  if (!token) return 'unavailable';
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    // SPEC-DELUSER-FIX2 §5 slice 3 — the Identity Toolkit call gets
    // the same 10 s deadline as the exchange; a timeout maps to
    // 'unavailable' (the existing partial-recovery path handles it).
    const res = await fetchWithTimeout(
      fetchImpl,
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.projectId}/accounts:delete`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ localId: uid }),
      },
      deps.timeoutMs ?? 10_000
    );
    if (res.ok) return 'deleted';
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const messages: string[] = [];
    if (body && typeof body === 'object') {
      const err = (body as Record<string, unknown>).error;
      if (err && typeof err === 'object') {
        const e = err as Record<string, unknown>;
        if (typeof e.message === 'string') messages.push(e.message);
        if (Array.isArray(e.errors)) {
          for (const item of e.errors) {
            if (
              item &&
              typeof item === 'object' &&
              typeof (item as Record<string, unknown>).message === 'string'
            ) {
              messages.push((item as Record<string, unknown>).message as string);
            }
          }
        }
      }
    }
    if (messages.some((m) => m.includes('USER_NOT_FOUND'))) return 'not-found';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export type UpdateAuthPasswordResult = 'updated' | 'not-found' | 'unavailable';

// Agent management (2026-12-12) — set a Firebase Auth user's password
// via the Identity Toolkit Admin REST API (accounts:update), with the
// EXISTING service account and the identitytoolkit scope already in
// the JWT — same mechanism as deleteFirebaseAuthUser above. The new
// password exists only in this request body: it is never logged,
// stored, audited or returned. Outcomes mirror the delete helper:
// 'updated' (200), 'not-found' (USER_NOT_FOUND), 'unavailable'
// (anything else: no service account, exchange failure, 403, 5xx,
// timeout). Note: Firebase revokes refresh tokens on a password
// change, but an already-issued ID token can stay valid until its
// ~1h expiry — documented in SPEC, not hidden.
export async function updateFirebaseAuthUserPassword(
  env: any,
  uid: string,
  newPassword: string,
  deps: AccessTokenDeps = {}
): Promise<UpdateAuthPasswordResult> {
  const sa = parseServiceAccount(env);
  if (!sa) return 'unavailable';
  const token =
    deps.accessToken ??
    (await getServiceAccountAccessTokenDetailed(env, deps)).token;
  if (!token) return 'unavailable';
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const res = await fetchWithTimeout(
      fetchImpl,
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.projectId}/accounts:update`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ localId: uid, password: newPassword }),
      },
      deps.timeoutMs ?? 10_000
    );
    if (res.ok) return 'updated';
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const messages: string[] = [];
    if (body && typeof body === 'object') {
      const err = (body as Record<string, unknown>).error;
      if (err && typeof err === 'object') {
        const e = err as Record<string, unknown>;
        if (typeof e.message === 'string') messages.push(e.message);
        if (Array.isArray(e.errors)) {
          for (const item of e.errors) {
            if (
              item &&
              typeof item === 'object' &&
              typeof (item as Record<string, unknown>).message === 'string'
            ) {
              messages.push((item as Record<string, unknown>).message as string);
            }
          }
        }
      }
    }
    if (messages.some((m) => m.includes('USER_NOT_FOUND'))) return 'not-found';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

// Human/AI separation: room owner creates an agent account. Admin
// REST accounts creation (identitytoolkit scope already granted).
// Returns new uid, 'exists' (email taken), or 'unavailable'.
export type CreateAuthUserResult =
  | { status: 'created'; uid: string }
  | { status: 'exists' }
  | { status: 'unavailable' };

export async function createFirebaseAuthUser(
  env: any,
  email: string,
  password: string,
  displayName: string,
  deps: AccessTokenDeps = {}
): Promise<CreateAuthUserResult> {
  const sa = parseServiceAccount(env);
  if (!sa) return { status: 'unavailable' };
  const token =
    deps.accessToken ??
    (await getServiceAccountAccessTokenDetailed(env, deps)).token;
  if (!token) return { status: 'unavailable' };
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const res = await fetchWithTimeout(
      fetchImpl,
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.projectId}/accounts`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, password, displayName }),
      },
      deps.timeoutMs ?? 10_000
    );
    let body: any = null;
    try { body = await res.json(); } catch { body = null; }
    if (res.ok && typeof body?.localId === 'string' && body.localId) {
      return { status: 'created', uid: body.localId };
    }
    const msg = JSON.stringify(body ?? '');
    if (msg.includes('EMAIL_EXISTS')) return { status: 'exists' };
    return { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}
