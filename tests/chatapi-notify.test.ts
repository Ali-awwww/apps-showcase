// SPEC-CHATAPI-1.0.0 §3.2 (M7) / §9 F4 — /api/notify: sender-only,
// dedupe, KV pointer update, webhook fan-out gated on the kill-switch,
// push outcome (SPEC-NOTIF-1.1.0 §9 F2) replacing the old
// fcm: not-built boundary.
import { readFileSync } from 'node:fs';
import { handleNotify } from '../functions/api/notify';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  TEST_ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
} from './helpers/chatapi-fake';

const D1_SCHEMA = ['0001_init', '0002_messages_version', '0003_creator_uid_index', '0004_push_subscriptions']
  .map((m) => readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8'))
  .join('\n');

const P256DH =
  'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';

async function vapidEnv(): Promise<Record<string, unknown>> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { ...TEST_ENV, VAPID_PRIVATE_KEY: JSON.stringify(jwk) };
}

function seed(db: ReturnType<typeof newFakeDb>) {
  db.docs.set('rooms/room1', { name: 'غرفة الاختبار' });
  db.docs.set('rooms/room1/members/mem1', { userId: 'uid1', status: 'approved' });
  db.docs.set('rooms/room1/members/mem2', { userId: 'uid2', status: 'approved' });
  db.docs.set('rooms/room1/messages/msg1', {
    senderUid: 'uid1',
    senderName: 'علي',
    text: 'مرحباً بالجميع',
    ts: new Date(1779000000000),
    mentions: [],
  });
  // uid2's webhook, scoped to room1.
  db.docs.set('users/uid2/webhooks/wh1', {
    url: 'https://example.com/hook',
    rooms: ['room1'],
    enabled: true,
    status: 'active',
    consecutiveFailures: 0,
  });
  db.docs.set('webhookSecrets/wh1', { secret: 'whsec-test-secret' });
}

describe('handleNotify', () => {
  test('401 without a bearer ID token; bot tokens cannot notify', async () => {
    const db = newFakeDb();
    seed(db);
    const { kv } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    const noAuth = await handleNotify(TEST_ENV, { roomId: 'room1', messageId: 'msg1' }, null, deps);
    expect(noAuth.status).toBe(401);
    const botToken = await handleNotify(TEST_ENV, { roomId: 'room1', messageId: 'msg1' }, 'Bearer chat_abc', deps);
    expect(botToken.status).toBe(401);
  });

  test('403 when the caller is not the message author; 404 for a missing message', async () => {
    const db = newFakeDb();
    seed(db);
    const { kv } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    const wrongAuthor = await handleNotify(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1' },
      'Bearer id-uid2',
      deps
    );
    expect(wrongAuthor.status).toBe(403);
    const missing = await handleNotify(
      TEST_ENV,
      { roomId: 'room1', messageId: 'nope' },
      'Bearer id-uid1',
      deps
    );
    expect(missing.status).toBe(404);
  });

  test('updates the KV pointer, dedupes the second call, push disabled when the flag is off', async () => {
    const db = newFakeDb();
    seed(db);
    const { kv, store, puts } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    // webhooksEnabled OFF by default → fan-out skipped; pushEnabled
    // OFF by default (fail closed) → push disabled, nothing sent.
    const first = await handleNotify(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1' },
      'Bearer id-uid1',
      deps
    );
    expect(first.status).toBe(200);
    expect(first.payload.ok).toBe(true);
    expect(first.payload.deduped).toBe(false);
    expect(first.payload.webhooks).toEqual({ skipped: true });
    expect(first.payload.push).toEqual({ status: 'disabled', attempted: 0, sent: 0, failed: 0, expired: 0, skipped: { 'push-disabled-flag': 1 }, failures: [] });
    expect(first.payload.fcm).toBeUndefined();
    expect(puts).toContain('room-latest:room1');
    const pointer = JSON.parse(store.get('room-latest:room1') ?? '{}');
    expect(pointer.messageId).toBe('msg1');
    const second = await handleNotify(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1' },
      'Bearer id-uid1',
      deps
    );
    expect(second.payload.deduped).toBe(true);
    expect(second.payload.push).toEqual({ status: 'skipped', attempted: 0, sent: 0, failed: 0, expired: 0, skipped: { deduped: 1 }, failures: [] });
  });

  test('fans out to webhooks when webhooksEnabled, INCLUDING the sender (SPEC-FIX3 §4.1)', async () => {
    const db = newFakeDb();
    seed(db);
    db.docs.set('platformConfig/chatapi', { webhooksEnabled: true });
    // uid1 also has a webhook — SPEC-FIX3 amends the old
    // sender-exclusion: a webhook is a room event-feed subscription,
    // so the sender's own webhook DOES receive their own message.
    db.docs.set('users/uid1/webhooks/whSelf', {
      url: 'https://example.com/self',
      rooms: ['room1'],
      enabled: true,
      status: 'active',
      consecutiveFailures: 0,
    });
    db.docs.set('webhookSecrets/whSelf', { secret: 'whsec-self' });
    const { kv } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    const delivered: string[] = [];
    const res = await handleNotify(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1' },
      'Bearer id-uid1',
      {
        ...deps,
        deliverFetch: (async (url: string) => {
          delivered.push(url);
          return { status: 200 };
        }) as unknown as typeof fetch,
        sleep: async () => {},
      }
    );
    expect(res.status).toBe(200);
    expect(delivered).toEqual(['https://example.com/self', 'https://example.com/hook']);
    const webhooks = res.payload.webhooks as any;
    expect(webhooks.attempted).toBe(2);
    expect(webhooks.delivered).toBe(2);
    expect(webhooks.failed).toBe(0);
  });

  test('a failing webhook is retried, its failure counted, and paused at 5', async () => {
    const db = newFakeDb();
    seed(db);
    db.docs.set('platformConfig/chatapi', { webhooksEnabled: true });
    db.docs.set('users/uid2/webhooks/wh1', {
      url: 'https://example.com/hook',
      rooms: ['room1'],
      enabled: true,
      status: 'active',
      consecutiveFailures: 4,
    });
    const { kv } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    const res = await handleNotify(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1' },
      'Bearer id-uid1',
      {
        ...deps,
        deliverFetch: (async () => ({ status: 500 })) as unknown as typeof fetch,
        sleep: async () => {},
      }
    );
    const webhooks = res.payload.webhooks as any;
    expect(webhooks.failed).toBe(1);
    expect(webhooks.paused).toEqual(['wh1']);
    const hook = db.docs.get('users/uid2/webhooks/wh1') as any;
    expect(hook.status).toBe('paused');
    expect(hook.consecutiveFailures).toBe(5);
  });

  test('the same message is never delivered twice to the same webhook', async () => {
    const db = newFakeDb();
    seed(db);
    db.docs.set('platformConfig/chatapi', { webhooksEnabled: true });
    const { kv } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    let calls = 0;
    const deliverFetch = (async () => {
      calls++;
      return { status: 200 };
    }) as unknown as typeof fetch;
    const auth = 'Bearer id-uid1';
    await handleNotify(TEST_ENV, { roomId: 'room1', messageId: 'msg1' }, auth, {
      ...deps,
      deliverFetch,
      sleep: async () => {},
    });
    // Clear the notify dedupe only (simulating a second notify call
    // that reaches fan-out again) — the webhook dedupe must still hold.
    kv.delete('notify:msg1');
    const second = await handleNotify(TEST_ENV, { roomId: 'room1', messageId: 'msg1' }, auth, {
      ...deps,
      deliverFetch,
      sleep: async () => {},
    });
    const webhooks = second.payload.webhooks as any;
    expect(webhooks.attempted).toBe(0);
    expect(calls).toBe(1);
  });
});

describe('handleNotify push (SPEC-NOTIF-1.1.0 §9 F2, D1-backed)', () => {
  async function seedD1(pushEnabled: boolean) {
    const d1 = createSqliteD1(D1_SCHEMA);
    const store = new D1ChatStore(d1);
    await store.putRoom('room1', {
      name: 'غرفة الاختبار',
      code: 'ROOM1CODE',
      creatorToken: 'tok1',
      createdAt: new Date(1000),
    });
    await store.putRoomMember('room1', 'mem1', { userId: 'uid1', status: 'approved', createdAt: new Date(1000) });
    await store.putRoomMember('room1', 'mem2', { userId: 'uid2', status: 'approved', createdAt: new Date(1000) });
    await store.createMessage('room1', 'msg1', {
      senderUid: 'uid1',
      senderName: 'علي',
      text: 'مرحباً بالجميع',
      ts: new Date(1779000000000),
      mentions: [],
    });
    await store.putPlatformConfig(
      'chatapi',
      { webhooksEnabled: false, pushEnabled },
      1780000000000
    );
    await store.upsertPushSubscription(
      { endpoint: 'https://fcm.googleapis.com/fcm/send/u2', uid: 'uid2', p256dh: P256DH, auth: AUTH },
      1000
    );
    return { d1, store };
  }

  test('pushEnabled sends one Web Push to the other member (SC3: never the sender)', async () => {
    const { d1, store } = await seedD1(true);
    try {
      const { kv } = makeFakeKv();
      const deps = guardDepsFor(newFakeDb(), kv);
      const delivered: string[] = [];
      const env = await vapidEnv();
      const res = await handleNotify(env, { roomId: 'room1', messageId: 'msg1' }, 'Bearer id-uid1', {
        ...deps,
        store,
        deliverFetch: (async (url: string) => {
          delivered.push(url);
          return { status: 201 };
        }) as unknown as typeof fetch,
        sleep: async () => {},
      });
      expect(res.status).toBe(200);
      expect(res.payload.push).toEqual({ status: 'sent', attempted: 1, sent: 1, failed: 0, expired: 0, skipped: {}, failures: [] });
      expect(delivered).toEqual(['https://fcm.googleapis.com/fcm/send/u2']);
    } finally {
      d1.close();
    }
  });

  test('pushEnabled=false sends nothing to anyone (SC7)', async () => {
    const { d1, store } = await seedD1(false);
    try {
      const { kv } = makeFakeKv();
      const deps = guardDepsFor(newFakeDb(), kv);
      const delivered: string[] = [];
      const env = await vapidEnv();
      const res = await handleNotify(env, { roomId: 'room1', messageId: 'msg1' }, 'Bearer id-uid1', {
        ...deps,
        store,
        deliverFetch: (async (url: string) => {
          delivered.push(url);
          return { status: 201 };
        }) as unknown as typeof fetch,
        sleep: async () => {},
      });
      expect(res.status).toBe(200);
      expect(res.payload.push).toEqual({ status: 'disabled', attempted: 0, sent: 0, failed: 0, expired: 0, skipped: { 'push-disabled-flag': 1 }, failures: [] });
      expect(delivered).toEqual([]);
    } finally {
      d1.close();
    }
  });

  test('a failing push service still answers 200 — the message is never failed by push (SC12)', async () => {
    const { d1, store } = await seedD1(true);
    try {
      const { kv } = makeFakeKv();
      const deps = guardDepsFor(newFakeDb(), kv);
      const env = await vapidEnv();
      const res = await handleNotify(env, { roomId: 'room1', messageId: 'msg1' }, 'Bearer id-uid1', {
        ...deps,
        store,
        deliverFetch: (async () => ({ status: 500 })) as unknown as typeof fetch,
        sleep: async () => {},
      });
      expect(res.status).toBe(200);
      expect(res.payload.ok).toBe(true);
      expect(res.payload.push).toEqual({ status: 'sent', attempted: 1, sent: 0, failed: 1, expired: 0, skipped: {}, failures: [{ httpStatus: 500, reason: 'http-error' }] });
    } finally {
      d1.close();
    }
  });

  test('a second notify for the same message never re-sends push (SC8)', async () => {
    const { d1, store } = await seedD1(true);
    try {
      const { kv } = makeFakeKv();
      const deps = guardDepsFor(newFakeDb(), kv);
      const env = await vapidEnv();
      let calls = 0;
      const deliverFetch = (async () => {
        calls++;
        return { status: 201 };
      }) as unknown as typeof fetch;
      const auth = 'Bearer id-uid1';
      const first = await handleNotify(env, { roomId: 'room1', messageId: 'msg1' }, auth, {
        ...deps,
        store,
        deliverFetch,
        sleep: async () => {},
      });
      expect((first.payload.push as any).sent).toBe(1);
      const second = await handleNotify(env, { roomId: 'room1', messageId: 'msg1' }, auth, {
        ...deps,
        store,
        deliverFetch,
        sleep: async () => {},
      });
      expect(second.payload.deduped).toBe(true);
      expect(second.payload.push).toEqual({ status: 'skipped', attempted: 0, sent: 0, failed: 0, expired: 0, skipped: { deduped: 1 }, failures: [] });
      expect(calls).toBe(1);
    } finally {
      d1.close();
    }
  });
});
