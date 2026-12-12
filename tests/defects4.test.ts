// Defects-4 cycle: (1) self-delete fresh-sign-in gate (auth_time),
// (2) assistant daily quota atomic reservation + refund, (3) dev
// status cannot suspend a developer/self, (4) webhook per-account
// cap + hourly creation rate limit. D1 sqlite shim + mocked fetch;
// no network, no real credentials.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { deleteOwnAccount } from '../functions/api/_lib/account-api';
import { createAgentWebhook } from '../functions/api/_lib/agent-management';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { setDevUserStatus } from '../functions/api/_lib/dev-api';
import { d1KvStore } from '../functions/api/_lib/kv-d1';
import { verifyFirebaseIdTokenClaims } from '../functions/api/_lib/notify-guard';
import { handleCreateWebhook } from '../functions/api/webhooks';
import {
  onRequestPost as chatOnRequestPost,
  refundDailyQuestionQuota,
  reserveDailyQuestionQuota,
} from '../functions/api/chat';

const SCHEMA = [
  '0001_init',
  '0002_messages_version',
  '0003_creator_uid_index',
  '0004_push_subscriptions',
  '0006_room_reports',
  '0009_member_type_media_duration',
  '0013_kv_store',
]
  .map((m) => readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8'))
  .join('\n');

const NOW = 1780000000000;
const NOW_SEC = Math.floor(NOW / 1000);

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1',
    'id-uid2': 'uid2',
    'id-uid4': 'uid4',
    'id-uid9': 'uid9',
  };
  return Promise.resolve(map[t] ?? null);
}

async function seedBase() {
  const d1 = createSqliteD1(SCHEMA);
  const run = async (sql: string, ...p: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...p).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify({ readApiEnabled: true, writeApiEnabled: true, webhooksEnabled: true })
  );
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('developer', ?, 1000)",
    JSON.stringify({ uid: 'uid9' })
  );
  for (const [uid, name, isDev] of [
    ['uid1', 'alice', 0],
    ['uid2', 'bob', 0],
    ['uid4', 'dave', 1],
    ['uid9', 'dev', 1],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1000, 1000)',
      uid, name, name, name, isDev, 'active'
    );
  }
  await run(
    "INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, members_version, created_at, updated_at) VALUES ('room1', 'room1', '12345678', 'tok', 'uid1', 0, 1000, 1000)"
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, member_type, proof_id, created_at, updated_at) VALUES ('m1', 'room1', 'Alice', 'approved', '12345678', 1, 'uid1', 'human', 'p', 1000, 1000)"
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, member_type, proof_id, created_at, updated_at) VALUES ('m2', 'room1', 'Bob', 'approved', '12345678', 0, 'uid2', 'ai', 'p', 1000, 1000)"
  );
  const store = new D1ChatStore(d1);
  return { d1, run, store };
}

describe('defect 1 — self-delete requires a fresh sign-in (auth_time)', () => {
  const claimsDeps = (store: any, authTimeSec: number | null) => ({
    store,
    nowMs: NOW,
    verifyIdTokenClaims: async (t: string) => {
      const uid = await verifyIdToken(t);
      return uid ? { uid, authTimeSec } : null;
    },
  });

  test('auth_time older than 10 minutes is refused, nothing deleted', async () => {
    const { store } = await seedBase();
    const res = await deleteOwnAccount(
      {},
      'Bearer id-uid2',
      claimsDeps(store, NOW_SEC - 601) as any
    );
    expect(res.status).toBe(401);
    expect(res.payload.code).toBe('reauth-required');
    expect(String(res.payload.error)).toContain('سجّل');
    expect(await store.getUser('uid2')).not.toBeNull();
  });

  test('missing auth_time and future auth_time fail closed', async () => {
    const { store } = await seedBase();
    for (const authTimeSec of [null, NOW_SEC + 3600]) {
      const res = await deleteOwnAccount(
        {},
        'Bearer id-uid2',
        claimsDeps(store, authTimeSec) as any
      );
      expect(res.status).toBe(401);
      expect(res.payload.code).toBe('reauth-required');
    }
    expect(await store.getUser('uid2')).not.toBeNull();
  });

  test('the uid-only verify seam cannot prove freshness', async () => {
    const { store } = await seedBase();
    const res = await deleteOwnAccount({}, 'Bearer id-uid2', {
      store,
      nowMs: NOW,
      verifyIdToken,
    } as any);
    expect(res.status).toBe(401);
    expect(res.payload.code).toBe('reauth-required');
  });

  test('exactly 10 minutes old passes the gate (fails later on missing SA)', async () => {
    const { store } = await seedBase();
    // uid2 exists and created no rooms; with no service account in
    // env the pipeline stops at the SA precondition (503) — proof
    // the re-auth gate let it through.
    const res = await deleteOwnAccount(
      {},
      'Bearer id-uid2',
      claimsDeps(store, NOW_SEC - 600) as any
    );
    expect(res.status).toBe(503);
    expect(res.payload.code).not.toBe('reauth-required');
  });

  test('real JWKS verification surfaces the auth_time claim', async () => {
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
    const jwk: any = await crypto.subtle.exportKey('jwk', pair.publicKey);
    jwk.kid = 'test-kid';
    const b64 = (obj: unknown) =>
      Buffer.from(JSON.stringify(obj)).toString('base64url');
    const header = b64({ alg: 'RS256', kid: 'test-kid', typ: 'JWT' });
    const payload = b64({
      sub: 'uid2',
      aud: 'test-proj',
      iss: 'https://securetoken.google.com/test-proj',
      exp: NOW_SEC + 3600,
      auth_time: NOW_SEC - 120,
    });
    const sig = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      pair.privateKey,
      new TextEncoder().encode(`${header}.${payload}`)
    );
    const token = `${header}.${payload}.${Buffer.from(sig).toString('base64url')}`;
    const claims = await verifyFirebaseIdTokenClaims(token, {
      projectId: 'test-proj',
      nowMs: NOW,
      fetchImpl: (async () => ({
        ok: true,
        json: async () => ({ keys: [jwk] }),
      })) as any,
    });
    expect(claims).toEqual({ uid: 'uid2', authTimeSec: NOW_SEC - 120, signInProvider: null, email: null });
  });
});

describe('defect 2 — assistant quota reserved atomically before Gemini', () => {
  test('25 parallel reservations against D1 kv_store yield exactly 20', async () => {
    const d1 = createSqliteD1(SCHEMA);
    const kv = d1KvStore(d1);
    const req = () =>
      new Request('https://example.invalid/api/chat', {
        headers: { 'cf-connecting-ip': '1.2.3.4' },
      });
    const results = await Promise.all(
      Array.from({ length: 25 }, () => reserveDailyQuestionQuota(kv, req()))
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(20);
    expect(results.filter((r) => !r.allowed && !r.unavailable)).toHaveLength(5);
    // Refund frees exactly one slot.
    const key = results.find((r) => r.allowed)!.key;
    await refundDailyQuestionQuota(kv, key);
    const again = await reserveDailyQuestionQuota(kv, req());
    expect(again.allowed).toBe(true);
    expect(again.used).toBe(19);
  });

  async function chatWorld(gemini: () => Promise<any>) {
    const d1 = createSqliteD1(SCHEMA);
    const kv = d1KvStore(d1);
    // Fresh latest snapshot in cache: no GitHub fetch.
    await kv.put(
      'latest:releases:v3',
      JSON.stringify({
        fetchedAt: Date.now(),
        items: [],
        githubAuthenticated: false,
        partialFailure: false,
      })
    );
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: any) => {
      calls.push(String(url));
      return gemini();
    }) as any;
    const post = () =>
      chatOnRequestPost({
        request: new Request('https://example.invalid/api/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'cf-connecting-ip': '5.6.7.8',
          },
          body: JSON.stringify({ message: 'مرحبا' }),
        }),
        env: { GEMINI_API_KEY: 'test-key', CHAT_DB: d1 },
      });
    const quotaValue = async () => {
      const today = new Date().toISOString().slice(0, 10);
      return kv.get(`rate:5.6.7.8:${today}`);
    };
    return {
      post,
      kv,
      quotaValue,
      calls,
      restore: () => {
        globalThis.fetch = originalFetch;
      },
    };
  }

  test('successful reply spends the reservation (remaining 19)', async () => {
    const w = await chatWorld(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: 'أهلاً!' }] } }],
      }),
    }));
    try {
      const res = await w.post();
      expect(res.status).toBe(200);
      const body: any = await res.json();
      expect(body.reply).toBe('أهلاً!');
      expect(body.remaining).toBe(19);
      expect(await w.quotaValue()).toBe('1');
    } finally {
      w.restore();
    }
  });

  test('Gemini failure refunds the reservation', async () => {
    const w = await chatWorld(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: { status: 'INVALID_ARGUMENT', message: 'bad' } }),
      text: async () => 'bad',
    }));
    try {
      const res = await w.post();
      expect(res.status).toBe(502);
      expect(await w.quotaValue()).toBe('0');
    } finally {
      w.restore();
    }
  });

  test('at the limit Gemini is never called', async () => {
    const w = await chatWorld(async () => {
      throw new Error('must not be called');
    });
    try {
      const today = new Date().toISOString().slice(0, 10);
      await w.kv.put(`rate:5.6.7.8:${today}`, '20', {
        expirationTtl: 24 * 60 * 60,
      });
      const res = await w.post();
      expect(res.status).toBe(200);
      const body: any = await res.json();
      expect(body.rateLimited).toBe(true);
      expect(body.remaining).toBe(0);
      expect(w.calls).toHaveLength(0);
      expect(await w.quotaValue()).toBe('20');
    } finally {
      w.restore();
    }
  });
});

describe('defect 3 — dev status cannot suspend a developer or self', () => {
  test('suspending self is refused and status is unchanged', async () => {
    const { store } = await seedBase();
    const res = await setDevUserStatus(
      {},
      { uid: 'uid9', status: 'suspended' },
      'Bearer id-uid9',
      { store, nowMs: NOW, verifyIdToken } as any
    );
    expect(res.status).toBe(403);
    expect(String(res.payload.error)).toContain('إيقاف');
    expect((await store.getUser('uid9'))!.data.status).not.toBe('suspended');
  });

  test('suspending another developer-flagged account is refused', async () => {
    const { store } = await seedBase();
    const res = await setDevUserStatus(
      {},
      { uid: 'uid4', status: 'suspended' },
      'Bearer id-uid9',
      { store, nowMs: NOW, verifyIdToken } as any
    );
    expect(res.status).toBe(403);
    expect((await store.getUser('uid4'))!.data.status).not.toBe('suspended');
  });

  test('suspending a normal account still works; reactivating a developer works', async () => {
    const { store } = await seedBase();
    const deps = { store, nowMs: NOW, verifyIdToken } as any;
    const suspended = await setDevUserStatus(
      {},
      { uid: 'uid2', status: 'suspended' },
      'Bearer id-uid9',
      deps
    );
    expect(suspended.status).toBe(200);
    expect((await store.getUser('uid2'))!.data.status).toBe('suspended');
    const reactivated = await setDevUserStatus(
      {},
      { uid: 'uid4', status: 'active' },
      'Bearer id-uid9',
      deps
    );
    expect(reactivated.status).toBe(200);
  });
});

describe('defect 4 — webhook cap 10 + creation rate limit 10/hour', () => {
  async function seedWebhooks(run: any, uid: string, n: number) {
    for (let i = 0; i < n; i++) {
      await run(
        "INSERT INTO webhooks (webhook_id, uid, url, rooms, name, enabled, status, consecutive_failures, created_at) VALUES (?, ?, 'https://example.com/h', '[\"room1\"]', 'h', 1, 'active', 0, 1000)",
        `wh_${uid}_${i}`,
        uid
      );
    }
  }

  test('the 11th webhook for an account is refused with 409', async () => {
    const { d1, run, store } = await seedBase();
    await seedWebhooks(run, 'uid1', 10);
    const res = await handleCreateWebhook(
      {},
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid1',
      { store, nowMs: NOW, verifyIdToken, kv: d1KvStore(d1) } as any
    );
    expect(res.status).toBe(409);
    expect(res.payload.code).toBe('webhook-limit');
    expect(String(res.payload.error)).toContain('10');
    expect(await store.listUserWebhooks('uid1')).toHaveLength(10);
  });

  test('10 creations in an hour pass, the 11th is rate-limited (429)', async () => {
    const { d1, store } = await seedBase();
    const kv = d1KvStore(d1);
    const deps = { store, nowMs: NOW, verifyIdToken, kv } as any;
    // Create + delete so the cap never bites; only the rate limit can.
    for (let i = 0; i < 10; i++) {
      const res = await handleCreateWebhook(
        {},
        { url: 'https://example.com/hook', rooms: ['room1'] },
        'Bearer id-uid1',
        { ...deps, generateId: () => `wh_rate_${i}` }
      );
      expect(res.status).toBe(201);
      await store.deleteWebhookPair('uid1', `wh_rate_${i}`);
    }
    const limited = await handleCreateWebhook(
      {},
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid1',
      { ...deps, generateId: () => 'wh_rate_11' }
    );
    expect(limited.status).toBe(429);
    expect(limited.payload.code).toBe('webhook-rate-limit');
    expect(typeof limited.payload.retryAfterSeconds).toBe('number');
    expect(await store.listUserWebhooks('uid1')).toHaveLength(0);
    // A different account has its own budget.
    const other = await handleCreateWebhook(
      {},
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid2',
      { ...deps, generateId: () => 'wh_other' }
    );
    expect(other.status).toBe(201);
  });

  test('agent webhook create enforces the cap on the agent account', async () => {
    const { d1, run, store } = await seedBase();
    await seedWebhooks(run, 'uid2', 10);
    const res = await createAgentWebhook(
      {},
      'room1',
      'm2',
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid1',
      { store, nowMs: NOW, verifyIdToken, kv: d1KvStore(d1) } as any
    );
    expect(res.status).toBe(409);
    expect(res.payload.code).toBe('webhook-limit');
    expect(await store.listUserWebhooks('uid2')).toHaveLength(10);
  });
});
