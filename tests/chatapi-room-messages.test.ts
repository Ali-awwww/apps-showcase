// SPEC-CHATAPI-1.0.0 §9 F2 / §10 — read API core: identity, membership,
// scope, KV fast path, pagination, coarse rate limit, kill-switch.
// Fake Firestore REST + fake KV; no network, no real credentials.
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import {
  TEST_ENV as ENV,
  guardDepsFor as depsFor,
  makeFakeKv as makeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);
const T1 = new Date(NOW - 30000);
const T2 = new Date(NOW);

async function buildDb() {
  const db: FakeDb = newFakeDb();
  db.docs.set('platformConfig/chatapi', { readApiEnabled: true, webhooksEnabled: false });
  db.docs.set('rooms/room1', {
    name: 'غرفة الاختبار',
    code: 'CODE1',
    creatorUid: 'uid1',
    createdAt: T0,
  });
  db.docs.set('rooms/room1/members/mem1', {
    name: 'علي',
    status: 'approved',
    roomCode: 'CODE1',
    isCreator: true,
    userId: 'uid1',
    proofId: 'p1',
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('rooms/room1/members/mem2', {
    name: 'خالد',
    status: 'approved',
    roomCode: 'CODE1',
    isCreator: false,
    userId: 'uid2',
    proofId: 'p2',
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('rooms/room1/messages/m1', {
    senderName: 'علي',
    memberId: 'mem1',
    senderUid: 'uid1',
    text: 'مرحباً @khalid',
    mentions: ['uid2'],
    roomCode: 'CODE1',
    ts: T0,
  });
  db.docs.set('rooms/room1/messages/m2', {
    senderName: 'خالد',
    memberId: 'mem2',
    senderUid: 'uid2',
    text: 'أهلاً',
    roomCode: 'CODE1',
    // RANKS-REMOVAL §7.2: legacy stored doc that still carries senderRank —
    // the read API must strip it, so the key-absence assertion below is
    // non-vacuous (it fails if the field is re-added to the payload).
    senderRank: 'قائد',
    ts: T1,
  });
  db.docs.set('rooms/room1/messages/m3', {
    senderName: 'علي',
    memberId: 'mem1',
    senderUid: 'uid1',
    text: 'صورة',
    mediaType: 'image',
    mediaUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-pic.jpg',
    roomCode: 'CODE1',
    ts: T2,
  });
  const token = 'chat_testtoken1234567890abcdefghij';
  const hash = await sha256Hex(token);
  db.docs.set(`botTokens/${hash}`, {
    uid: 'uid1',
    tokenId: 'tok1',
    rooms: ['room1'],
    revoked: false,
    createdAt: T0,
    lastUsedAt: new Date(NOW - 2 * 60 * 60 * 1000),
  });
  return { db, token, hash };
}

describe('GET /api/room-messages — identity and scope', () => {
  test('401 with no Authorization header', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(ENV, { roomId: 'room1' }, null, depsFor(db, kv));
    expect(res.status).toBe(401);
  });

  test('401 for an unknown bot token', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer chat_doesnotexist',
      depsFor(db, kv)
    );
    expect(res.status).toBe(401);
  });

  test('403 when the bot token scope does not include the room', async () => {
    const { db, token } = await buildDb();
    db.docs.set('rooms/room2', {
      name: 'غرفة أخرى',
      code: 'CODE2',
      creatorUid: 'uid2',
      createdAt: T0,
    });
    db.docs.set('rooms/room2/members/mem9', {
      name: 'علي',
      status: 'approved',
      roomCode: 'CODE2',
      isCreator: false,
      userId: 'uid1',
      proofId: 'p9',
      createdAt: T0,
      updatedAt: T0,
    });
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room2' },
      `Bearer ${token}`,
      depsFor(db, kv)
    );
    expect(res.status).toBe(403);
    // The same token CAN read the room inside its scope.
    const { kv: kv2 } = makeKv();
    const res2 = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${token}`,
      depsFor(db, kv2)
    );
    expect(res2.status).toBe(200);
  });

  test('403 for a signed-in user who is not an approved member', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid9',
      depsFor(db, kv)
    );
    expect(res.status).toBe(403);
  });

  test('404 for an unknown room', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room_nope' },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(404);
  });

  test('503 when the read-API kill-switch is off', async () => {
    const { db } = await buildDb();
    db.docs.set('platformConfig/chatapi', { readApiEnabled: false, webhooksEnabled: false });
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(503);
  });

  test('503 when no service account is configured', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      {},
      { roomId: 'room1' },
      'Bearer id-uid1',
      { ...depsFor(db, kv), accessToken: undefined as unknown as string }
    );
    expect(res.status).toBe(503);
  });
});

describe('GET /api/room-messages — payload, pagination, fast path', () => {
  test('200 first page: messages in order, mentions + media included, hasMore/nextCursor', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 2 },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
    const p = res.payload as any;
    expect(p.roomName).toBe('غرفة الاختبار');
    expect(p.messages.map((m: any) => m.id)).toEqual(['m1', 'm2']);
    expect(p.messages[0].mentions).toEqual(['uid2']);
    // RANKS-REMOVAL §7.2 / §9.7: the read-API payload has NO senderRank key —
    // m2's stored doc still carries a legacy senderRank, so this fails if
    // the field is ever re-added to the response.
    for (const m of p.messages as Array<Record<string, unknown>>) {
      expect('senderRank' in m).toBe(false);
    }
    expect(p.hasMore).toBe(true);
    expect(p.nextCursor).toBe('m2');
  });

  test('pagination with after returns only newer messages', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const d = depsFor(db, kv);
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm2', limit: 50 },
      'Bearer id-uid1',
      d
    );
    expect(res.status).toBe(200);
    const p = res.payload as any;
    expect(p.messages.map((m: any) => m.id)).toEqual(['m3']);
    expect(p.messages[0].media.mediaType).toBe('image');
    expect(p.hasMore).toBe(false);
  });

  // QA-B1 regression: paging with `after` and pages still left must
  // report hasMore true — the inclusive startAt cursor doc must not
  // eat the one extra doc fetched to detect the next page.
  test('paging with after reports hasMore true while pages remain (QA-B1)', async () => {
    const { db } = await buildDb();
    const first = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm1', limit: 1 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(first.status).toBe(200);
    const p1 = first.payload as any;
    expect(p1.messages.map((m: any) => m.id)).toEqual(['m2']);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextCursor).toBe('m2');
    const second = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm2', limit: 1 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(second.status).toBe(200);
    const p2 = second.payload as any;
    expect(p2.messages.map((m: any) => m.id)).toEqual(['m3']);
    expect(p2.hasMore).toBe(false);
  });

  test('400 for an unknown after cursor', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm_nope' },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(400);
  });

  test('fast path: after == KV pointer answers empty with no Firestore message read', async () => {
    const { db } = await buildDb();
    const { kv, store } = makeKv();
    store.set('room-latest:room1', JSON.stringify({ messageId: 'm3', ts: NOW }));
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm3' },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
    expect((res.payload as any).messages).toEqual([]);
    expect((res.payload as any).hasMore).toBe(false);
    expect(db.runQueryCalls.filter((c) => c.endsWith('/messages'))).toEqual([]);
    // SPEC-FIX5 H3 — the fast path also performs no LIST read.
    expect(db.listCalls).toEqual([]);
  });

  test('fallback: absent KV pointer reads Firestore directly', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm2' },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
    expect((res.payload as any).messages.map((m: any) => m.id)).toEqual(['m3']);
    // SPEC-FIX5 H3 — the fallback read is a LIST call now, not runQuery.
    expect(db.listCalls).toEqual(['rooms/room1/messages']);
    expect(db.runQueryCalls.filter((c) => c.endsWith('/messages'))).toEqual([]);
  });

  test('429 when polling beyond burst 2 within 2 seconds', async () => {
    const { db } = await buildDb();
    const { kv, puts } = makeKv();
    const d = depsFor(db, kv);
    const first = await fetchRoomMessagesPage(ENV, { roomId: 'room1' }, 'Bearer id-uid1', d);
    expect(first.status).toBe(200);
    // Burst 2: the poll tick's recovery refetch is allowed back-to-back.
    const second = await fetchRoomMessagesPage(ENV, { roomId: 'room1' }, 'Bearer id-uid1', d);
    expect(second.status).toBe(200);
    const third = await fetchRoomMessagesPage(ENV, { roomId: 'room1' }, 'Bearer id-uid1', d);
    expect(third.status).toBe(429);
    expect(third.retryAfterSeconds).toBeGreaterThan(0);
    // Window writes for the two allowed polls only — rejected poll wrote nothing.
    expect(puts.filter((k) => k.startsWith('lastpoll:')).length).toBe(2);
  });

  test('bot token with stale lastUsedAt is touched once (hourly at most)', async () => {
    const { db, token, hash } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${token}`,
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
    const touch = db.patches.filter((p) => p.path === `botTokens/${hash}`);
    expect(touch.length).toBe(1);
    expect((db.docs.get(`botTokens/${hash}`) as any).lastUsedAt instanceof Date).toBe(true);
  });
});
