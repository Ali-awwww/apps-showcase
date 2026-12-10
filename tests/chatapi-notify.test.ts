// SPEC-CHATAPI-1.0.0 §3.2 (M7) / §9 F4 — /api/notify: sender-only,
// dedupe, KV pointer update, webhook fan-out gated on the kill-switch,
// FCM boundary (not-built, never silent).
import { handleNotify } from '../functions/api/notify';
import {
  TEST_ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
} from './helpers/chatapi-fake';

function seed(db: ReturnType<typeof newFakeDb>) {
  db.docs.set('rooms/room1', { name: 'غرفة الاختبار' });
  db.docs.set('rooms/room1/members/mem1', { userId: 'uid1', status: 'approved' });
  db.docs.set('rooms/room1/members/mem2', { userId: 'uid2', status: 'approved' });
  db.docs.set('rooms/room1/messages/msg1', {
    senderUid: 'uid1',
    senderName: 'علي',
    senderRank: 'قائد',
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

  test('updates the KV pointer, dedupes the second call, marks FCM not-built', async () => {
    const db = newFakeDb();
    seed(db);
    const { kv, store, puts } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    // webhooksEnabled OFF by default → fan-out skipped.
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
    expect(first.payload.fcm).toEqual({ status: 'not-built', sent: 0 });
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
