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
        scope:
          'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging',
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
