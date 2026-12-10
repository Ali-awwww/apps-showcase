// REVIEW-FIX1 nit 3 (RED first) — webhook-handler end-to-end with the
// REAL verify path, symmetric to the createBotToken handler test in
// chatapi-fix1-verify.test.ts: locally minted RS256 JWT + mocked JWKS
// fetch (no verifyIdToken seam) + fake Firestore backend with
// webhooksEnabled ON and approved membership. POST /api/webhooks must
// succeed and return the webhookId + the secret exactly once.
import { handleCreateWebhook } from '../functions/api/webhooks';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import {
  TEST_ENV as ENV,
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

function combinedFetch(db: FakeDb, key: MintedKey): typeof fetch {
  const restFetch = makeFakeFetch(db);
  return (async (url: string, init?: RequestInit) => {
    if (String(url).includes('service_accounts/v1/jwk')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ keys: [key.jwk] }),
      };
    }
    return restFetch(url, init);
  }) as unknown as typeof fetch;
}

describe('nit 3 — handleCreateWebhook end-to-end, real verify path', () => {
  test('minted JWT + webhooksEnabled ON + approved membership -> 201 + webhookId + secret once', async () => {
    const key = await mintKey('test-kid-1');
    const token = await mintIdToken(key, validClaims(), 'test-kid-1');
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    // NO verifyIdToken seam: the real JWKS path is under test.
    // Deterministic id/secret so the once-only return is asserted exactly.
    const res = await handleCreateWebhook(
      ENV,
      { url: 'https://example.com/hook', rooms: ['room1'], name: 'خادمي' },
      `Bearer ${token}`,
      {
        fetchImpl: combinedFetch(db, key),
        accessToken: 'test-access-token',
        projectId: PROJECT,
        nowMs: NOW,
        kv,
        generateId: () => 'wh_test123',
        generateSecret: () => 'whsec_testsecret',
      }
    );
    expect(res.status).toBe(201);
    const p = res.payload as any;
    expect(p.ok).toBe(true);
    expect(p.webhookId).toBe('wh_test123');
    expect(p.secret).toBe('whsec_testsecret');
    // Stored under the caller's webhooks + the server-only secret doc.
    const stored = db.docs.get('users/uid1/webhooks/wh_test123');
    expect(stored).toBeDefined();
    expect(stored!.url).toBe('https://example.com/hook');
    expect(stored!.rooms).toEqual(['room1']);
    const secretDoc = db.docs.get('webhookSecrets/wh_test123');
    expect(secretDoc).toBeDefined();
    expect(secretDoc!.ownerUid).toBe('uid1');
    expect(secretDoc!.secret).toBe('whsec_testsecret');
    expect(secretDoc!.secretHash).toBe(await sha256Hex('whsec_testsecret'));
  });

  test('same handler with a wrong-audience JWT -> 401', async () => {
    const key = await mintKey('test-kid-1');
    const token = await mintIdToken(key, validClaims({ aud: 'wrong' }), 'test-kid-1');
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const res = await handleCreateWebhook(
      ENV,
      { url: 'https://example.com/hook', rooms: ['room1'] },
      `Bearer ${token}`,
      {
        fetchImpl: combinedFetch(db, key),
        accessToken: 'test-access-token',
        projectId: PROJECT,
        nowMs: NOW,
        kv,
      }
    );
    expect(res.status).toBe(401);
    expect((res.payload as any).error).toBe('يلزم تسجيل الدخول أولاً.');
    expect(db.creates).toHaveLength(0);
  });
});
