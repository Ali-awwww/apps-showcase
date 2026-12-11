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
  const raw = env?.FCM_SERVICE_ACCOUNT_JSON;
  if (typeof raw !== 'string' || !raw.trim()) return null;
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
      return null;
    }
    return { projectId, clientEmail, privateKey };
  } catch {
    return null;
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
}

// Exchange the service-account JWT for a short-lived OAuth2 access token.
// Returns null when no service account is configured or the exchange fails
// (callers fail closed — no Firestore/FCM access without it).
export async function getServiceAccountAccessToken(
  env: any,
  deps: AccessTokenDeps = {}
): Promise<string | null> {
  const sa = parseServiceAccount(env);
  if (!sa) return null;
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const jwt = await createServiceAccountJwt(
      sa,
      deps.nowMs ?? Date.now(),
      deps.signJwt
    );
    const res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }).toString(),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: unknown };
    return typeof data.access_token === 'string' ? data.access_token : null;
  } catch {
    return null;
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
  const token = deps.accessToken ?? (await getServiceAccountAccessToken(env, deps));
  if (!token) return 'unavailable';
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const res = await fetchImpl(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.projectId}/accounts:delete`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ localId: uid }),
      }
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
