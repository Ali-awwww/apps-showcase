// SCOPE ADDITION (parent order 2026-12-10 20:21) — bot-token auth for
// the inbox READ endpoint: GET /api/inbox/<inboxId> accepts EITHER the
// X-Inbox-Key (existing path, unchanged) OR Authorization: Bearer
// <chat_ token>. TDD RED first.
import {
  handleInboxRead,
  inboxCursorKey,
  inboxEventKey,
  inboxOwnerIndexKey,
} from '../functions/api/_lib/inbox';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import {
  TEST_ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const AGENT_UID = 'uid1';
const OTHER_UID = 'uid2';
const INBOX_ID = 'inbox_AAAAAAAAAAAAAAAA';
const OTHER_INBOX_ID = 'inbox_BBBBBBBBBBBBBBBB';
const READ_KEY = 'ibk_test-read-key-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OTHER_READ_KEY = 'ibk_test-read-key-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const BASE_MS = 1780000000000;

async function seedToken(db: FakeDb, tokenText: string, uid: string, rooms: string[]) {
  const hash = await sha256Hex(tokenText);
  db.docs.set(`botTokens/${hash}`, {
    uid,
    tokenId: `tok-${uid}`,
    rooms,
    revoked: false,
    lastUsedAt: null,
  });
}

async function seedEvent(
  kv: any,
  inboxId: string,
  messageId: string,
  text: string,
  nowMs: number
) {
  await kv.put(
    inboxEventKey(inboxId, messageId),
    JSON.stringify({
      event: 'message.created',
      roomId: 'room1',
      roomName: 'غرفة الاختبار',
      message: { id: messageId, senderName: 'معاذ', text, ts: null, mentions: [] },
      sentAt: new Date(nowMs).toISOString(),
      receivedAt: new Date(nowMs).toISOString(),
    })
  );
}

async function makeWorld() {
  const db = newFakeDb();
  db.docs.set('platformConfig/chatapi', { webhooksEnabled: true });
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
  const otherHash = await sha256Hex(OTHER_READ_KEY);
  await fake.kv.put(
    `inbox:${OTHER_INBOX_ID}`,
    JSON.stringify({
      agentUid: OTHER_UID,
      readKeyHash: otherHash,
      createdAt: new Date(BASE_MS).toISOString(),
    })
  );
  // Owner index (written at provisioning; see BUILD §9).
  await fake.kv.put(inboxOwnerIndexKey(AGENT_UID), INBOX_ID);
  await fake.kv.put(inboxOwnerIndexKey(OTHER_UID), OTHER_INBOX_ID);
  await seedToken(db, 'chat_tok-uid1', AGENT_UID, ['room1']);
  await seedToken(db, 'chat_tok-uid2', OTHER_UID, ['room1']);
  await seedToken(db, 'chat_revoked', AGENT_UID, ['room1']);
  // Revoke it: the seed above writes revoked:false; flip it.
  const revokedHash = await sha256Hex('chat_revoked');
  const revokedDoc = db.docs.get(`botTokens/${revokedHash}`)!;
  db.docs.set(`botTokens/${revokedHash}`, { ...revokedDoc, revoked: true });
  await seedEvent(fake.kv, INBOX_ID, 'msg1', 'مرحبا', BASE_MS);
  await seedEvent(fake.kv, INBOX_ID, 'msg2', 'أهلا', BASE_MS + 1000);
  const deps = guardDepsFor(db, fake.kv, BASE_MS);
  return { db, ...fake, deps };
}

type World = Awaited<ReturnType<typeof makeWorld>>;

describe('INBOX token auth — read via bot token', () => {
  test('1. token owner reads own inbox -> 200, exactly the seeded events, same shape as the readKey path', async () => {
    const world = await makeWorld();
    const res = await handleInboxRead(
      TEST_ENV,
      INBOX_ID,
      null,
      world.deps,
      'Bearer chat_tok-uid1'
    );
    expect(res.status).toBe(200);
    const payload = res.payload as any;
    expect(payload.ok).toBe(true);
    expect(payload.count).toBe(2);
    expect(payload.hasMore).toBe(false);
    expect(payload.events.map((e: any) => e.message.id)).toEqual(['msg1', 'msg2']);
    expect(payload.events[0].message.text).toBe('مرحبا');
  });

  test('2. cross-owner -> 403, nothing read, cursor untouched', async () => {
    const world = await makeWorld();
    const res = await handleInboxRead(
      TEST_ENV,
      OTHER_INBOX_ID,
      null,
      world.deps,
      'Bearer chat_tok-uid1'
    );
    expect(res.status).toBe(403);
    expect((res.payload as any).error).toBe('هذا الصندوق ليس لك.');
    expect(world.store.get(inboxCursorKey(OTHER_INBOX_ID))).toBe(undefined);
    expect(world.store.get(inboxCursorKey(INBOX_ID))).toBe(undefined);
  });

  test('3. bad token -> 401: unknown / revoked / garbage Bearer / valid ID token', async () => {
    const world = await makeWorld();
    for (const auth of [
      'Bearer chat_nope',
      'Bearer chat_revoked',
      'Bearer xyz',
      'Bearer id-uid1',
    ]) {
      const res = await handleInboxRead(TEST_ENV, INBOX_ID, null, world.deps, auth);
      expect(res.status).toBe(401);
      expect((res.payload as any).error).toBe('يلزم رمز صالح للقراءة.');
    }
    expect(world.store.get(inboxCursorKey(INBOX_ID))).toBe(undefined);
  });

  test('4. readKey path still works, unchanged', async () => {
    const world = await makeWorld();
    const res = await handleInboxRead(TEST_ENV, INBOX_ID, READ_KEY, world.deps);
    expect(res.status).toBe(200);
    expect((res.payload as any).count).toBe(2);
    expect((res.payload as any).events.map((e: any) => e.message.id)).toEqual([
      'msg1',
      'msg2',
    ]);
    const wrong = await handleInboxRead(TEST_ENV, INBOX_ID, 'ibk_wrong', world.deps);
    expect(wrong.status).toBe(401);
    expect((wrong.payload as any).error).toBe('مفتاح القراءة غير صالح.');
    const missing = await handleInboxRead(TEST_ENV, INBOX_ID, null, world.deps);
    expect(missing.status).toBe(401);
    expect((missing.payload as any).error).toBe('مفتاح القراءة غير صالح.');
  });

  test('5. cursor identical across auth paths (shared KV cursor)', async () => {
    const world = await makeWorld();
    const viaToken = await handleInboxRead(
      TEST_ENV,
      INBOX_ID,
      null,
      world.deps,
      'Bearer chat_tok-uid1'
    );
    expect((viaToken.payload as any).count).toBe(2);
    const viaKey = await handleInboxRead(TEST_ENV, INBOX_ID, READ_KEY, world.deps);
    expect((viaKey.payload as any).count).toBe(0);
    expect((viaKey.payload as any).events).toEqual([]);
    // Mirror: readKey first, then token -> [].
    const world2 = await makeWorld();
    const first = await handleInboxRead(TEST_ENV, INBOX_ID, READ_KEY, world2.deps);
    expect((first.payload as any).count).toBe(2);
    const second = await handleInboxRead(
      TEST_ENV,
      INBOX_ID,
      null,
      world2.deps,
      'Bearer chat_tok-uid1'
    );
    expect((second.payload as any).count).toBe(0);
  });

  test('6. precedence: a present X-Inbox-Key wins over Authorization', async () => {
    const world = await makeWorld();
    // Wrong readKey + valid token -> the readKey path answers 401.
    const wrongKey = await handleInboxRead(
      TEST_ENV,
      INBOX_ID,
      'ibk_wrong',
      world.deps,
      'Bearer chat_tok-uid1'
    );
    expect(wrongKey.status).toBe(401);
    expect((wrongKey.payload as any).error).toBe('مفتاح القراءة غير صالح.');
    // Correct readKey + ANOTHER owner's token -> the readKey path
    // answers 200; the token is ignored entirely.
    const rightKey = await handleInboxRead(
      TEST_ENV,
      INBOX_ID,
      READ_KEY,
      world.deps,
      'Bearer chat_tok-uid2'
    );
    expect(rightKey.status).toBe(200);
    expect((rightKey.payload as any).count).toBe(2);
  });

  // Migration 0010: ownership proof is the record's agentUid, not
  // the KV owner index (a KV quota outage must not block token
  // reads). No index + matching record owner still reads; another
  // agent's token is 403 (covered above).
  test('7. token path with no owner index -> 200 (record agentUid is the proof)', async () => {
    const world = await makeWorld();
    await world.kv.delete(inboxOwnerIndexKey(AGENT_UID));
    const res = await handleInboxRead(
      TEST_ENV,
      INBOX_ID,
      null,
      world.deps,
      'Bearer chat_tok-uid1'
    );
    expect(res.status).toBe(200);
  });
});
