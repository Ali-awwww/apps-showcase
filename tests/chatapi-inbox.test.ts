// SPEC-INBOX-1.0.0 §5 — webhook inbox receiver tests (TDD RED first).
// Fake-based, following the existing ChatAPI suites: makeFakeDb (Firestore)
// + makeFakeKv (KV, extended with list). Deliveries are signed with the
// REAL signWebhookPayload — a fake signer would prove nothing.
import { readFileSync } from 'node:fs';
import {
  generateInboxId,
  generateInboxReadKey,
  handleInboxRead,
  handleInboxReceive,
  inboxCursorKey,
  inboxEventKey,
} from '../functions/api/_lib/inbox';
import { onRequestGet } from '../functions/api/inbox/[inboxId]';
import {
  buildWebhookPayload,
  signWebhookPayload,
} from '../functions/api/_lib/webhook-deliver';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import {
  TEST_ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
} from './helpers/chatapi-fake';

const AGENT_UID = 'uid1';
const OTHER_UID = 'uid2';
const ROOM_ID = 'room1';
const INBOX_ID = 'inbox_AAAAAAAAAAAAAAAA';
const OTHER_INBOX_ID = 'inbox_BBBBBBBBBBBBBBBB';
const READ_KEY = 'ibk_test-read-key-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OTHER_READ_KEY = 'ibk_test-read-key-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const SECRET1 = 'whsec_agent1-secret';
const SECRET2 = 'whsec_agent2-secret';
const BASE_MS = 1780000000000;

type World = Awaited<ReturnType<typeof makeWorld>>;

async function makeWorld(flag = true, secondAgent = false) {
  const db = newFakeDb();
  db.docs.set('platformConfig/chatapi', { webhooksEnabled: flag });
  db.docs.set(`users/${AGENT_UID}/webhooks/wh_agent1`, {
    url: `https://apps-showcase.pages.dev/api/inbox/${INBOX_ID}`,
    rooms: [ROOM_ID],
    enabled: true,
    status: 'active',
  });
  db.docs.set('webhookSecrets/wh_agent1', {
    ownerUid: AGENT_UID,
    secret: SECRET1,
    secretHash: 'hash1',
  });
  if (secondAgent) {
    db.docs.set(`users/${OTHER_UID}/webhooks/wh_agent2`, {
      url: 'https://example.com/hook',
      rooms: [ROOM_ID],
      enabled: true,
      status: 'active',
    });
    db.docs.set('webhookSecrets/wh_agent2', {
      ownerUid: OTHER_UID,
      secret: SECRET2,
      secretHash: 'hash2',
    });
  }
  const fake = makeFakeKv();
  const readKeyHash = await sha256Hex(READ_KEY);
  await fake.kv.put(
    `inbox:${INBOX_ID}`,
    JSON.stringify({
      agentUid: AGENT_UID,
      readKeyHash,
      createdAt: new Date(BASE_MS).toISOString(),
    })
  );
  const deps = guardDepsFor(db, fake.kv);
  return { db, ...fake, deps, inboxId: INBOX_ID, readKey: READ_KEY };
}

async function addSecondInbox(world: World) {
  const readKeyHash = await sha256Hex(OTHER_READ_KEY);
  await world.kv.put(
    `inbox:${OTHER_INBOX_ID}`,
    JSON.stringify({
      agentUid: OTHER_UID,
      readKeyHash,
      createdAt: new Date(BASE_MS).toISOString(),
    })
  );
}

function payloadBody(messageId: string, text = 'مرحبا', nowMs = BASE_MS) {
  const payload = buildWebhookPayload(
    ROOM_ID,
    'غرفة الاختبار',
    { id: messageId, senderName: 'معاذ', text },
    nowMs
  );
  return JSON.stringify(payload);
}

async function deliver(
  world: World,
  opts: {
    inboxId?: string;
    body?: string;
    secret?: string;
    signature?: string | null;
    eventHeader?: string | null;
    nowMs?: number;
  } = {}
) {
  const body = opts.body ?? payloadBody('msg1', 'مرحبا', opts.nowMs ?? BASE_MS);
  const signature =
    opts.signature === undefined
      ? await signWebhookPayload(opts.secret ?? SECRET1, body)
      : opts.signature;
  return handleInboxReceive(
    TEST_ENV,
    opts.inboxId ?? world.inboxId,
    body,
    signature,
    opts.eventHeader === undefined ? 'message.created' : opts.eventHeader,
    { ...world.deps, nowMs: opts.nowMs ?? BASE_MS }
  );
}

function eventKeysIn(world: World, inboxId: string = world.inboxId) {
  return [...world.store.keys()].filter((k) =>
    k.startsWith(`inbox:${inboxId}:event:`)
  );
}

describe('handleInboxReceive', () => {
  test('case 1: valid signature stores the event (200, stored: true)', async () => {
    const world = await makeWorld();
    const res = await deliver(world, { nowMs: BASE_MS });
    expect(res.status).toBe(200);
    expect(res.payload.ok).toBe(true);
    expect(res.payload.stored).toBe(true);
    const stored = world.store.get(inboxEventKey(world.inboxId, 'msg1'));
    expect(typeof stored).toBe('string');
    const parsed = JSON.parse(stored!);
    expect(parsed.event).toBe('message.created');
    expect(parsed.roomId).toBe(ROOM_ID);
    expect(parsed.message.id).toBe('msg1');
    expect(parsed.message.text).toBe('مرحبا');
    expect(typeof parsed.receivedAt).toBe('string');
    expect(new Date(parsed.receivedAt).getTime()).toBe(BASE_MS);
  });

  test('case 2: wrong signature -> 401, nothing stored', async () => {
    const world = await makeWorld();
    const res = await deliver(world, { secret: 'whsec_wrong-secret' });
    expect(res.status).toBe(401);
    expect(eventKeysIn(world)).toEqual([]);
  });

  test('case 3: missing signature header -> 401, nothing stored', async () => {
    const world = await makeWorld();
    const res = await deliver(world, { signature: null });
    expect(res.status).toBe(401);
    expect(eventKeysIn(world)).toEqual([]);
  });

  test('case 4: wrong event header -> 401, nothing stored', async () => {
    const world = await makeWorld();
    const res = await deliver(world, { eventHeader: 'message.deleted' });
    expect(res.status).toBe(401);
    expect(eventKeysIn(world)).toEqual([]);
  });

  test('case 5: malformed body -> 400, nothing stored', async () => {
    const world = await makeWorld();
    // Not JSON (signed over the raw body, so only the shape can fail it).
    const notJson = await deliver(world, { body: 'this is not json' });
    expect(notJson.status).toBe(400);
    // Wrong payload event.
    const wrongEventBody = JSON.stringify({
      event: 'message.deleted',
      roomId: ROOM_ID,
      message: { id: 'msg1', senderName: 'معاذ', text: 'x' },
    });
    const wrongEvent = await deliver(world, { body: wrongEventBody });
    expect(wrongEvent.status).toBe(400);
    // Missing message.id.
    const noIdBody = JSON.stringify({
      event: 'message.created',
      roomId: ROOM_ID,
      message: { senderName: 'معاذ', text: 'x' },
    });
    const noId = await deliver(world, { body: noIdBody });
    expect(noId.status).toBe(400);
    // Empty roomId.
    const noRoomBody = JSON.stringify({
      event: 'message.created',
      roomId: '',
      message: { id: 'msg1', senderName: 'معاذ', text: 'x' },
    });
    const noRoom = await deliver(world, { body: noRoomBody });
    expect(noRoom.status).toBe(400);
    // Over 64 KB.
    const bigBody = JSON.stringify({
      event: 'message.created',
      roomId: ROOM_ID,
      message: { id: 'msg-big', senderName: 'معاذ', text: 'x'.repeat(70000) },
    });
    const big = await deliver(world, { body: bigBody });
    expect(big.status).toBe(400);
    expect(eventKeysIn(world)).toEqual([]);
  });

  test('case 6: unknown or malformed inbox -> 404, nothing stored', async () => {
    const world = await makeWorld();
    const unknown = await deliver(world, { inboxId: 'inbox_CCCCCCCCCCCCCCCC' });
    expect(unknown.status).toBe(404);
    const malformed = await deliver(world, { inboxId: 'not-an-inbox' });
    expect(malformed.status).toBe(404);
    expect(eventKeysIn(world)).toEqual([]);
  });

  test('case 7: duplicate delivery -> 200 stored:false duplicate:true, one entry', async () => {
    const world = await makeWorld();
    const first = await deliver(world, { nowMs: BASE_MS });
    expect(first.status).toBe(200);
    expect(first.payload.stored).toBe(true);
    const second = await deliver(world, { nowMs: BASE_MS + 5000 });
    expect(second.status).toBe(200);
    expect(second.payload.stored).toBe(false);
    expect(second.payload.duplicate).toBe(true);
    expect(eventKeysIn(world)).toEqual([inboxEventKey(world.inboxId, 'msg1')]);
  });

  test('case 8: webhooksEnabled false -> 503, nothing stored', async () => {
    const world = await makeWorld(false);
    const res = await deliver(world);
    expect(res.status).toBe(503);
    expect(eventKeysIn(world)).toEqual([]);
  });

  test('case 14: event put carries expirationTtl 604800 (7 days)', async () => {
    const world = await makeWorld();
    const res = await deliver(world);
    expect(res.status).toBe(200);
    const eventPut = world.putCalls.find(
      (c) => c.key === inboxEventKey(world.inboxId, 'msg1')
    );
    expect(eventPut !== undefined).toBe(true);
    expect(eventPut!.opts !== undefined).toBe(true);
    expect(eventPut!.opts.expirationTtl).toBe(604800);
  });

  test('case 15: delivery signed with ANOTHER agent secret -> 401', async () => {
    const world = await makeWorld(true, true);
    const res = await deliver(world, { secret: SECRET2 });
    expect(res.status).toBe(401);
    expect(eventKeysIn(world)).toEqual([]);
  });

  test('case 17: Firestore list failure -> 500, never a silent success', async () => {
    const world = await makeWorld();
    world.db.listErrorFor = (path: string) =>
      path === `users/${AGENT_UID}/webhooks`
        ? { status: 500, body: { error: { status: 'INTERNAL' } } }
        : null;
    const res = await deliver(world);
    expect(res.status).toBe(500);
    expect(eventKeysIn(world)).toEqual([]);
  });
});

describe('handleInboxRead', () => {
  test('case 9: correct key returns stored events oldest-first; second read is empty', async () => {
    const world = await makeWorld();
    await deliver(world, {
      body: payloadBody('msg1', 'الأولى', BASE_MS),
      nowMs: BASE_MS,
    });
    await deliver(world, {
      body: payloadBody('msg2', 'الثانية', BASE_MS + 1000),
      nowMs: BASE_MS + 1000,
    });
    const first = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      world.readKey,
      world.deps
    );
    expect(first.status).toBe(200);
    expect(first.payload.ok).toBe(true);
    expect(first.payload.count).toBe(2);
    expect(first.payload.hasMore).toBe(false);
    const events = first.payload.events as Array<{
      message: { id: string };
      receivedAt: string;
    }>;
    expect(events.map((e) => e.message.id)).toEqual(['msg1', 'msg2']);
    expect(typeof events[0].receivedAt).toBe('string');
    // Cursor advanced past the last event.
    const cursor = world.store.get(inboxCursorKey(world.inboxId));
    expect(typeof cursor).toBe('string');
    // An empty read writes nothing.
    const putsBefore = world.puts.length;
    const second = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      world.readKey,
      world.deps
    );
    expect(second.status).toBe(200);
    expect(second.payload.events).toEqual([]);
    expect(second.payload.count).toBe(0);
    expect(world.puts.length).toBe(putsBefore);
  });

  test('case 10: wrong key -> 401; missing key -> 401; ?key= does NOT authenticate', async () => {
    const world = await makeWorld();
    await deliver(world);
    const wrong = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      'ibk_wrong-key',
      world.deps
    );
    expect(wrong.status).toBe(401);
    const missing = await handleInboxRead(TEST_ENV, world.inboxId, null, world.deps);
    expect(missing.status).toBe(401);
    // The handler never sees query params: a key passed as ?key= is
    // not a header, so it authenticates nothing.
    const queryOnly = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      null,
      world.deps
    );
    expect(queryOnly.status).toBe(401);
    // The stored event is still there — the failed reads consumed nothing.
    const ok = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      world.readKey,
      world.deps
    );
    expect(ok.status).toBe(200);
    expect(ok.payload.count).toBe(1);
  });

  test('case 11: read from unknown or malformed inbox -> 404', async () => {
    const world = await makeWorld();
    const unknown = await handleInboxRead(
      TEST_ENV,
      'inbox_CCCCCCCCCCCCCCCC',
      world.readKey,
      world.deps
    );
    expect(unknown.status).toBe(404);
    const malformed = await handleInboxRead(
      TEST_ENV,
      'not-an-inbox',
      world.readKey,
      world.deps
    );
    expect(malformed.status).toBe(404);
  });

  test('case 12: at most 100 events per read; next read continues at the cursor', async () => {
    const world = await makeWorld();
    for (let i = 0; i < 150; i++) {
      const id = `msg-${String(i).padStart(3, '0')}`;
      await world.kv.put(
        inboxEventKey(world.inboxId, id),
        JSON.stringify({
          event: 'message.created',
          roomId: ROOM_ID,
          message: { id, senderName: 'معاذ', text: `رسالة ${i}` },
          receivedAt: new Date(BASE_MS + i * 1000).toISOString(),
        }),
        { expirationTtl: 604800 }
      );
    }
    const first = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      world.readKey,
      world.deps
    );
    expect(first.status).toBe(200);
    expect(first.payload.count).toBe(100);
    expect(first.payload.hasMore).toBe(true);
    const firstEvents = first.payload.events as Array<{ message: { id: string } }>;
    expect(firstEvents[0].message.id).toBe('msg-000');
    expect(firstEvents[99].message.id).toBe('msg-099');
    const second = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      world.readKey,
      world.deps
    );
    expect(second.status).toBe(200);
    expect(second.payload.count).toBe(50);
    expect(second.payload.hasMore).toBe(false);
    const secondEvents = second.payload.events as Array<{ message: { id: string } }>;
    expect(secondEvents[0].message.id).toBe('msg-100');
    expect(secondEvents[49].message.id).toBe('msg-149');
    const third = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      world.readKey,
      world.deps
    );
    expect(third.payload.events).toEqual([]);
  });

  test('case 13: read is NOT gated on the kill-switch (flag off -> still 200)', async () => {
    const world = await makeWorld(false);
    await world.kv.put(
      inboxEventKey(world.inboxId, 'msg1'),
      JSON.stringify({
        event: 'message.created',
        roomId: ROOM_ID,
        message: { id: 'msg1', senderName: 'معاذ', text: 'مرحبا' },
        receivedAt: new Date(BASE_MS).toISOString(),
      }),
      { expirationTtl: 604800 }
    );
    const res = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      world.readKey,
      world.deps
    );
    expect(res.status).toBe(200);
    expect(res.payload.count).toBe(1);
  });

  test('case 16: read never returns another inbox events', async () => {
    const world = await makeWorld(true, true);
    await addSecondInbox(world);
    await deliver(world, {
      inboxId: world.inboxId,
      body: payloadBody('msg-A', 'لصندوق الأول', BASE_MS),
      nowMs: BASE_MS,
    });
    await deliver(world, {
      inboxId: OTHER_INBOX_ID,
      body: payloadBody('msg-B', 'لصندوق الثاني', BASE_MS),
      secret: SECRET2,
      nowMs: BASE_MS,
    });
    const readA = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      world.readKey,
      world.deps
    );
    expect(readA.status).toBe(200);
    const eventsA = readA.payload.events as Array<{ message: { id: string } }>;
    expect(eventsA.map((e) => e.message.id)).toEqual(['msg-A']);
    const readB = await handleInboxRead(
      TEST_ENV,
      OTHER_INBOX_ID,
      OTHER_READ_KEY,
      world.deps
    );
    expect(readB.status).toBe(200);
    const eventsB = readB.payload.events as Array<{ message: { id: string } }>;
    expect(eventsB.map((e) => e.message.id)).toEqual(['msg-B']);
  });

  test('same-millisecond events order by messageId (sort-key tie-break)', async () => {
    const world = await makeWorld();
    await deliver(world, {
      body: payloadBody('msg-b', 'الثانية', BASE_MS),
      nowMs: BASE_MS,
    });
    await deliver(world, {
      body: payloadBody('msg-a', 'الأولى', BASE_MS),
      nowMs: BASE_MS,
    });
    const res = await handleInboxRead(
      TEST_ENV,
      world.inboxId,
      world.readKey,
      world.deps
    );
    const events = res.payload.events as Array<{ message: { id: string } }>;
    expect(events.map((e) => e.message.id)).toEqual(['msg-a', 'msg-b']);
  });
});

describe('inbox route (thin wrapper)', () => {
  test('GET with ?key= query param and no header -> 401 (query keys never authenticate)', async () => {
    const world = await makeWorld();
    await deliver(world);
    const req = new Request(
      `https://apps-showcase.pages.dev/api/inbox/${world.inboxId}?key=${encodeURIComponent(world.readKey)}`
    );
    const res = await onRequestGet({
      env: { ...TEST_ENV, VISITS_KV: world.kv },
      request: req,
      params: { inboxId: world.inboxId },
    });
    expect(res.status).toBe(401);
  });

  test('GET from an unknown inbox -> 404', async () => {
    const world = await makeWorld();
    const req = new Request(
      'https://apps-showcase.pages.dev/api/inbox/inbox_CCCCCCCCCCCCCCCC'
    );
    const res = await onRequestGet({
      env: { ...TEST_ENV, VISITS_KV: world.kv },
      request: req,
      params: { inboxId: 'inbox_CCCCCCCCCCCCCCCC' },
    });
    expect(res.status).toBe(404);
  });
});

describe('inbox id / key generators', () => {
  test('generateInboxId is inbox_ + 16 base64url chars, unique per call', () => {
    const a = generateInboxId();
    const b = generateInboxId();
    expect(a).toMatch(/^inbox_[A-Za-z0-9_-]{16}$/);
    expect(b).toMatch(/^inbox_[A-Za-z0-9_-]{16}$/);
    expect(a).not.toBe(b);
  });

  test('generateInboxReadKey is ibk_ + 43 base64url chars, unique per call', () => {
    const a = generateInboxReadKey();
    const b = generateInboxReadKey();
    expect(a).toMatch(/^ibk_[A-Za-z0-9_-]{43}$/);
    expect(b).toMatch(/^ibk_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });
});

// REV-B2: inbox.ts + [inboxId].ts must not depend on node:crypto —
// Cloudflare Pages Functions run without nodejs_compat, so a node:
// import would 500 in production while every Bun test stays green.
describe('inbox.ts uses WebCrypto only (REV-B2)', () => {
  test('no node: import remains in functions/api/_lib/inbox.ts or inbox/[inboxId].ts', () => {
    for (const file of [
      '../functions/api/_lib/inbox.ts',
      '../functions/api/inbox/[inboxId].ts',
    ]) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(src).not.toContain('node:');
      expect(src).not.toContain('randomBytes');
      expect(src).not.toContain('createHash');
    }
  });
});
