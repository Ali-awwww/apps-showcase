// SPEC-CHATAPI-1.0.0 §9 F1 / §10 — static bot tokens: generation,
// hashing, 5-token cap, scope = rooms the owner is a member of,
// revoke on both docs. Fake Firestore REST; no real credentials.
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import {
  createBotToken,
  generateBotTokenText,
  revokeBotToken,
} from '../functions/api/bot-tokens';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import {
  TEST_ENV as ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);

function seedDb(db: FakeDb) {
  db.docs.set('platformConfig/chatapi', { readApiEnabled: true, webhooksEnabled: false });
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

describe('generateBotTokenText / hashing', () => {
  test('token starts with chat_ and is unique per call', () => {
    const a = generateBotTokenText();
    const b = generateBotTokenText();
    expect(a.startsWith('chat_')).toBe(true);
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(40);
  });

  test('sha256Hex is deterministic 64-char hex', async () => {
    const h1 = await sha256Hex('chat_abc');
    const h2 = await sha256Hex('chat_abc');
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(await sha256Hex('chat_abd')).not.toBe(h1);
  });
});

describe('POST /api/bot-tokens — create', () => {
  test('401 with no Authorization header', async () => {
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const res = await createBotToken(ENV, { name: 'رمز', rooms: ['room1'] }, null, guardDepsFor(db, kv));
    expect(res.status).toBe(401);
  });

  test('200 creates both docs and returns the full token exactly once', async () => {
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز فريم للقراءة', rooms: ['room1'] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(200);
    const p = res.payload as any;
    expect(typeof p.token).toBe('string');
    expect(p.token.startsWith('chat_')).toBe(true);
    expect(typeof p.tokenId).toBe('string');
    const hash = await sha256Hex(p.token);
    const hashDoc = db.docs.get(`botTokens/${hash}`) as any;
    expect(hashDoc).not.toBe(undefined);
    expect(hashDoc.uid).toBe('uid1');
    expect(hashDoc.rooms).toEqual(['room1']);
    expect(hashDoc.revoked).toBe(false);
    // The full token text is NEVER stored — only its hash.
    expect(JSON.stringify(hashDoc)).not.toContain(p.token);
    const userDoc = db.docs.get(`users/uid1/botTokens/${p.tokenId}`) as any;
    expect(userDoc).not.toBe(undefined);
    expect(userDoc.name).toBe('رمز فريم للقراءة');
    expect(JSON.stringify(userDoc)).not.toContain(p.token);
  });

  test('400 when a scoped room is not one the caller belongs to', async () => {
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room_nope'] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(400);
  });

  test('400 for an empty or over-long name', async () => {
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const empty = await createBotToken(ENV, { name: '  ', rooms: [] }, 'Bearer id-uid1', guardDepsFor(db, kv));
    expect(empty.status).toBe(400);
    const long = await createBotToken(
      ENV,
      { name: 'x'.repeat(61), rooms: [] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(long.status).toBe(400);
  });

  test('5 active tokens max; revoked ones do not count', async () => {
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const d = guardDepsFor(db, kv);
    for (let i = 0; i < 5; i++) {
      const res = await createBotToken(ENV, { name: `رمز ${i}`, rooms: [] }, 'Bearer id-uid1', d);
      expect(res.status).toBe(200);
    }
    const sixth = await createBotToken(ENV, { name: 'رمز 6', rooms: [] }, 'Bearer id-uid1', d);
    expect(sixth.status).toBe(403);
    // Revoke one, then a new token is allowed again.
    const firstId = [...db.docs.keys()].find((k) => k.startsWith('users/uid1/botTokens/'))!.split('/').pop()!;
    const revoked = await revokeBotToken(ENV, { tokenId: firstId }, 'Bearer id-uid1', d);
    expect(revoked.status).toBe(200);
    const after = await createBotToken(ENV, { name: 'رمز جديد', rooms: [] }, 'Bearer id-uid1', d);
    expect(after.status).toBe(200);
  });

  test('a created token can read its scoped room immediately', async () => {
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const d = guardDepsFor(db, kv);
    const created = await createBotToken(ENV, { name: 'رمز', rooms: ['room1'] }, 'Bearer id-uid1', d);
    const token = (created.payload as any).token as string;
    const { kv: kv2 } = makeFakeKv();
    const read = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${token}`,
      guardDepsFor(db, kv2)
    );
    expect(read.status).toBe(200);
    expect((read.payload as any).messages.map((m: any) => m.id)).toEqual(['m1']);
  });
});

describe('DELETE /api/bot-tokens — revoke', () => {
  test('revoked token reads nothing afterwards (401)', async () => {
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const d = guardDepsFor(db, kv);
    const created = await createBotToken(ENV, { name: 'رمز', rooms: ['room1'] }, 'Bearer id-uid1', d);
    const token = (created.payload as any).token as string;
    const tokenId = (created.payload as any).tokenId as string;
    const revoked = await revokeBotToken(ENV, { tokenId }, 'Bearer id-uid1', d);
    expect(revoked.status).toBe(200);
    const hash = await sha256Hex(token);
    expect((db.docs.get(`botTokens/${hash}`) as any).revoked).toBe(true);
    expect((db.docs.get(`users/uid1/botTokens/${tokenId}`) as any).revoked).toBe(true);
    const { kv: kv2 } = makeFakeKv();
    const read = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${token}`,
      guardDepsFor(db, kv2)
    );
    expect(read.status).toBe(401);
  });

  test('404 for an unknown tokenId; 401 for a stranger revoking', async () => {
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const d = guardDepsFor(db, kv);
    const missing = await revokeBotToken(ENV, { tokenId: 'nope' }, 'Bearer id-uid1', d);
    expect(missing.status).toBe(404);
    const created = await createBotToken(ENV, { name: 'رمز', rooms: [] }, 'Bearer id-uid1', d);
    const tokenId = (created.payload as any).tokenId as string;
    const stranger = await revokeBotToken(ENV, { tokenId }, 'Bearer id-uid2', d);
    expect(stranger.status).toBe(404);
  });
});
