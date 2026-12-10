// SPEC-FIX1-1.0.0 defect 2 — DIAGNOSIS, in order:
// (1) real verifyFirebaseIdToken with a locally minted RS256 JWT +
// mocked JWKS fetch (no verifyIdToken seam);
// (2) createBotToken end-to-end with the real verify path + fake
// Firestore (flag ON, approved membership) -> 200 + chat_ token;
// (3) client services send Authorization: Bearer <token>.
// If (1)/(2) fail, the bug is server-side; if (1)-(3) pass, it is
// client-side (auth.currentUser null at click time).
import { verifyFirebaseIdToken } from '../functions/api/_lib/notify-guard';
import { createBotToken } from '../functions/api/bot-tokens';
import { createBotToken as createBotTokenClient } from '../src/services/botTokens';
import { registerWebhook } from '../src/services/webhooks';
import {
  TEST_ENV as ENV,
  TEST_PROJECT,
  makeFakeFetch,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const NOW_SEC = Math.floor(NOW / 1000);
const PROJECT = 'gen-lang-client-0307978632';
const ISS = `https://securetoken.google.com/${PROJECT}`;
const T0 = new Date(NOW - 60000);

function b64url(buf: ArrayBuffer | Uint8Array): string {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

interface MintedKey {
  pair: CryptoKeyPair;
  jwk: Record<string, unknown>;
}

async function mintKey(kid: string): Promise<MintedKey> {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as Record<
    string,
    unknown
  >;
  jwk.kid = kid;
  return { pair, jwk };
}

async function mintIdToken(
  key: MintedKey,
  claims: Record<string, unknown>,
  kid: string
): Promise<string> {
  const header = b64url(
    new TextEncoder().encode(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }))
  );
  const payload = b64url(new TextEncoder().encode(JSON.stringify(claims)));
  const sig = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    key.pair.privateKey,
    new TextEncoder().encode(`${header}.${payload}`)
  );
  return `${header}.${payload}.${b64url(sig)}`;
}

function validClaims(overrides: Record<string, unknown> = {}) {
  return {
    sub: 'uid1',
    aud: PROJECT,
    iss: ISS,
    exp: NOW_SEC + 3600,
    iat: NOW_SEC - 60,
    ...overrides,
  };
}

function jwksFetch(jwk: Record<string, unknown>) {
  return (async (url: string) => {
    if (!String(url).includes('service_accounts/v1/jwk')) {
      throw new Error(`unexpected fetch to ${url}`);
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ keys: [jwk] }),
    };
  }) as unknown as typeof fetch;
}

function seedDb(db: FakeDb) {
  db.docs.set('platformConfig/chatapi', { readApiEnabled: true, webhooksEnabled: true });
  db.docs.set('rooms/room1', {
    name: 'غرفة الاختبار',
    code: 'CODE1',
    creatorUid: 'uid1',
    ranks: ['قائد', 'عضو'],
    createdAt: T0,
  });
  db.docs.set('rooms/room1/members/mem1', {
    name: 'علي',
    rank: 'قائد',
    status: 'approved',
    roomCode: 'CODE1',
    preAllowed: true,
    isCreator: true,
    userId: 'uid1',
    proofId: 'p1',
    createdAt: T0,
    updatedAt: T0,
  });
}

describe('defect 2 (1) — real verifyFirebaseIdToken, minted RS256 JWT', () => {
  test('valid token returns the sub', async () => {
    const key = await mintKey('test-kid-1');
    const token = await mintIdToken(key, validClaims(), 'test-kid-1');
    const uid = await verifyFirebaseIdToken(token, {
      fetchImpl: jwksFetch(key.jwk),
      projectId: PROJECT,
      nowMs: NOW,
    });
    expect(uid).toBe('uid1');
  });

  test('wrong audience -> null', async () => {
    const key = await mintKey('test-kid-1');
    const token = await mintIdToken(key, validClaims({ aud: 'some-other-project' }), 'test-kid-1');
    const uid = await verifyFirebaseIdToken(token, {
      fetchImpl: jwksFetch(key.jwk),
      projectId: PROJECT,
      nowMs: NOW,
    });
    expect(uid).toBeNull();
  });

  test('expired token -> null', async () => {
    const key = await mintKey('test-kid-1');
    const token = await mintIdToken(key, validClaims({ exp: NOW_SEC - 10 }), 'test-kid-1');
    const uid = await verifyFirebaseIdToken(token, {
      fetchImpl: jwksFetch(key.jwk),
      projectId: PROJECT,
      nowMs: NOW,
    });
    expect(uid).toBeNull();
  });

  test('unknown kid -> null', async () => {
    const key = await mintKey('test-kid-1');
    const token = await mintIdToken(key, validClaims(), 'unknown-kid');
    const uid = await verifyFirebaseIdToken(token, {
      fetchImpl: jwksFetch(key.jwk),
      projectId: PROJECT,
      nowMs: NOW,
    });
    expect(uid).toBeNull();
  });

  test('missing iss -> null (the exact-issuer check rejects it too)', async () => {
    const key = await mintKey('test-kid-1');
    const { iss: _iss, ...claimsNoIss } = validClaims();
    const token = await mintIdToken(key, claimsNoIss, 'test-kid-1');
    const uid = await verifyFirebaseIdToken(token, {
      fetchImpl: jwksFetch(key.jwk),
      projectId: PROJECT,
      nowMs: NOW,
    });
    expect(uid).toBeNull();
  });

  test('tampered signature -> null', async () => {
    const key = await mintKey('test-kid-1');
    const token = await mintIdToken(key, validClaims(), 'test-kid-1');
    const parts = token.split('.');
    const sig = parts[2]!;
    const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
    const tampered = `${parts[0]}.${parts[1]}.${flipped}`;
    const uid = await verifyFirebaseIdToken(tampered, {
      fetchImpl: jwksFetch(key.jwk),
      projectId: PROJECT,
      nowMs: NOW,
    });
    expect(uid).toBeNull();
  });
});

describe('defect 2 (2) — createBotToken end-to-end, real verify path', () => {
  test('minted JWT + flag ON + approved membership -> 200 + chat_ token', async () => {
    const key = await mintKey('test-kid-1');
    const token = await mintIdToken(key, validClaims(), 'test-kid-1');
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const restFetch = makeFakeFetch(db);
    const combined = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('service_accounts/v1/jwk')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ keys: [key.jwk] }),
        };
      }
      return restFetch(url, init);
    }) as unknown as typeof fetch;
    // NO verifyIdToken seam: the real JWKS path is under test.
    // projectId here is the Firebase project (token audience); the
    // REST project comes from the test service account (test-proj).
    const deps = {
      fetchImpl: combined,
      accessToken: 'test-access-token',
      projectId: PROJECT,
      nowMs: NOW,
      kv,
    };
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      `Bearer ${token}`,
      deps
    );
    expect(res.status).toBe(200);
    const p = res.payload as any;
    expect(typeof p.token).toBe('string');
    expect(p.token.startsWith('chat_')).toBe(true);
  });

  test('same handler with a wrong-audience JWT -> 401', async () => {
    const key = await mintKey('test-kid-1');
    const token = await mintIdToken(key, validClaims({ aud: 'wrong' }), 'test-kid-1');
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const restFetch = makeFakeFetch(db);
    const combined = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('service_accounts/v1/jwk')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ keys: [key.jwk] }),
        };
      }
      return restFetch(url, init);
    }) as unknown as typeof fetch;
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      `Bearer ${token}`,
      { fetchImpl: combined, accessToken: 'test-access-token', projectId: PROJECT, nowMs: NOW, kv }
    );
    expect(res.status).toBe(401);
    expect((res.payload as any).error).toBe('يلزم تسجيل الدخول أولاً.');
  });
});

describe('defect 2 (3) — client services send the token', () => {
  test('createBotToken sends Authorization: Bearer <token>', async () => {
    let authHeader = '';
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      authHeader = (init?.headers as Record<string, string>)?.Authorization ?? '';
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          token: 'chat_secret123',
          tokenId: 'tok1',
          name: 'رمز',
          rooms: ['room1'],
        }),
      };
    }) as unknown as typeof fetch;
    const created = await createBotTokenClient('رمز', ['room1'], {
      fetchImpl,
      getIdToken: async () => 'id-token-abc',
    });
    expect(created.token).toBe('chat_secret123');
    expect(authHeader).toBe('Bearer id-token-abc');
  });

  test('registerWebhook sends Authorization: Bearer <token>', async () => {
    let authHeader = '';
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      authHeader = (init?.headers as Record<string, string>)?.Authorization ?? '';
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, webhookId: 'wh_1', secret: 'whsec_x' }),
      };
    }) as unknown as typeof fetch;
    const res = await registerWebhook('https://example.com/hook', ['room1'], 'خادمي', {
      fetchImpl,
      getIdToken: async () => 'id-token-xyz',
    });
    expect(res).toEqual({ webhookId: 'wh_1', secret: 'whsec_x' });
    expect(authHeader).toBe('Bearer id-token-xyz');
  });
});
