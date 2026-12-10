// SPEC-FIX2-1.0.0 — defect 3 regression tests (TDD RED first):
// the room CREATOR must count as an approved member in all three
// server paths (bot tokens, room-messages read, webhook create), even
// when their member doc is missing, stale, or marked removed.
// Non-creator behaviour is unchanged: approved members in, others out.
import { createBotToken } from '../functions/api/bot-tokens';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import { handleCreateWebhook } from '../functions/api/webhooks';
import {
  TEST_ENV as ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);

// Room created by uid1. Member docs are added per-test to model the
// live defect shapes (missing / stale userId / removed).
function seedRoom(db: FakeDb, creatorUid = 'uid1') {
  db.docs.set('platformConfig/chatapi', { readApiEnabled: true, webhooksEnabled: true });
  db.docs.set('rooms/room1', {
    name: 'غرفة الاختبار',
    code: 'CODE1',
    creatorUid,
    ranks: ['قائد', 'عضو'],
    createdAt: T0,
  });
  db.docs.set('rooms/room1/messages/m1', {
    senderName: 'علي',
    senderRank: 'قائد',
    memberId: 'mem1',
    senderUid: 'uid1',
    text: 'مرحباً',
    roomCode: 'CODE1',
    ts: T0,
  });
}

function memberDoc(userId: string, status: string) {
  return {
    name: 'عضو',
    rank: 'عضو',
    status,
    roomCode: 'CODE1',
    preAllowed: false,
    isCreator: false,
    userId,
    proofId: 'p',
    createdAt: T0,
    updatedAt: T0,
  };
}

describe('FIX2 — bot-token create: creator counts as approved member', () => {
  test('1. creator with NO member doc at all -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const { kv } = makeFakeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(200);
  });

  test('2. creator whose member doc has a STALE userId (different uid) -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem1', memberDoc('uid9', 'approved'));
    const { kv } = makeFakeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(200);
  });

  test("3. creator whose member doc has status 'removed' -> 200", async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem1', memberDoc('uid1', 'removed'));
    const { kv } = makeFakeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(200);
  });

  test('4. ordinary approved member (not creator) -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'approved'));
    const { kv } = makeFakeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      'Bearer id-uid2',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(200);
  });

  test('5. non-member (no member doc, not creator) -> 400', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const { kv } = makeFakeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      'Bearer id-uid9',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(400);
  });

  test("6. removed member (status 'removed', not creator) -> 400", async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'removed'));
    const { kv } = makeFakeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      'Bearer id-uid2',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(400);
  });
});

describe('FIX2 — room-messages read: creator counts as approved member', () => {
  test('7a. creator with no member doc, valid ID token -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const { kv } = makeFakeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(200);
    expect((res.payload as any).messages.map((m: any) => m.id)).toEqual(['m1']);
  });

  test('7b. non-member -> 403', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const { kv } = makeFakeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid9',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(403);
  });
});

describe('FIX2 — webhook create: creator counts as approved member', () => {
  test('8a. creator with no member doc -> 201', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const { kv } = makeFakeKv();
    const res = await handleCreateWebhook(
      ENV,
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid1',
      { ...guardDepsFor(db, kv), generateId: () => 'wh_fix2', generateSecret: () => 'whsec_fix2' }
    );
    expect(res.status).toBe(201);
    expect(res.payload.webhookId).toBe('wh_fix2');
  });

  test('8b. non-member -> 403', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const { kv } = makeFakeKv();
    const res = await handleCreateWebhook(
      ENV,
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid9',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(403);
  });
});

describe('FIX2 — missing room keeps the existing errors', () => {
  test('9a. tokens -> 400', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const { kv } = makeFakeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room_nope'] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(400);
  });

  test('9b. webhook -> 403', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const { kv } = makeFakeKv();
    const res = await handleCreateWebhook(
      ENV,
      { url: 'https://example.com/hook', rooms: ['room_nope'] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(403);
  });

  test('9c. read -> 404', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const { kv } = makeFakeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room_nope' },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(404);
  });
});
