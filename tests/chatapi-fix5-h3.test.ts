// Fix-5 H3 — replace runQuery with firestoreRestList +
// in-memory sort for the messages read (and the membership leg-3
// fallback). Live diagnosis proven 2026-12-10 ~18:18 +03: BOTH runQueries
// (messages + members) return 0 rows while getDoc/list work and the docs
// provably exist, so the fault is systematic to the runQuery path.
//
// RED first: with the fake's runQuery forced to return [] (the live
// H3 shape — `db.runQueryEmptyFor`), the runQuery-based read returns []
// and these tests FAIL; the list-based read returns the docs and they
// PASS. Fake Firestore REST + fake KV; no network, no real credentials.
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import {
  firestoreRestRunQuery,
  type FirestoreRestDeps,
} from '../functions/api/_lib/firestore-rest';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import {
  TEST_ENV as ENV,
  TEST_PROJECT,
  guardDepsFor as depsFor,
  makeFakeKv as makeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);
const T1 = new Date(NOW - 30000);
const T2 = new Date(NOW);

// Distinctive strings for the privacy test — if any probe line ever
// carried message contents, a token, or a uid, these assertions fail.
const SECRET_TEXT = 'H3-SECRET-TEXT-7Q3Z';
const SECRET_SENDER = 'H3-SECRET-SENDER-7Q3Z';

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
    text: SECRET_TEXT,
    mentions: [],
    roomCode: 'CODE1',
    ts: T0,
  });
  db.docs.set('rooms/room1/messages/m2', {
    senderName: SECRET_SENDER,
    memberId: 'mem2',
    senderUid: 'uid2',
    text: 'أهلاً',
    roomCode: 'CODE1',
    ts: T1,
  });
  db.docs.set('rooms/room1/messages/m3', {
    senderName: 'علي',
    memberId: 'mem1',
    senderUid: 'uid1',
    text: 'صورة',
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

// The live H3 shape: EVERY runQuery returns [] although docs exist.
function forceRunQueryEmpty(db: FakeDb) {
  db.runQueryEmptyFor = () => true;
}

describe('FIX5 H3 — list-based read returns docs when runQuery returns []', () => {
  test('read returns all messages in ts order with runQuery forced empty', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(200);
    const p = res.payload as any;
    expect(p.messages.map((m: any) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(p.hasMore).toBe(false);
    expect(p.nextCursor).toBe('m3');
  });

  test('pagination: limit/hasMore/after identical to the old contract', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    const first = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 2 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(first.status).toBe(200);
    const p1 = first.payload as any;
    expect(p1.messages.map((m: any) => m.id)).toEqual(['m1', 'm2']);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextCursor).toBe('m2');
    const second = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm2', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(second.status).toBe(200);
    const p2 = second.payload as any;
    expect(p2.messages.map((m: any) => m.id)).toEqual(['m3']);
    expect(p2.hasMore).toBe(false);
  });

  test('paging with after reports hasMore true while pages remain (QA-B1 shape)', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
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

  test('out-of-order insertion still sorts by ts, tiebreak by document id', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    // Re-seed in reverse insertion order, plus a ts tie (mA/mB share T1).
    db.docs.delete('rooms/room1/messages/m1');
    db.docs.delete('rooms/room1/messages/m2');
    db.docs.delete('rooms/room1/messages/m3');
    db.docs.set('rooms/room1/messages/m3', {
      senderName: 'علي',
      memberId: 'mem1',
      senderUid: 'uid1',
      text: 'صورة',
      roomCode: 'CODE1',
      ts: T2,
    });
    db.docs.set('rooms/room1/messages/mB', {
      senderName: 'خالد',
      memberId: 'mem2',
      senderUid: 'uid2',
      text: 'تعادل ب',
      roomCode: 'CODE1',
      ts: T1,
    });
    db.docs.set('rooms/room1/messages/mA', {
      senderName: 'خالد',
      memberId: 'mem2',
      senderUid: 'uid2',
      text: 'تعادل أ',
      roomCode: 'CODE1',
      ts: T1,
    });
    db.docs.set('rooms/room1/messages/m1', {
      senderName: 'علي',
      memberId: 'mem1',
      senderUid: 'uid1',
      text: SECRET_TEXT,
      mentions: [],
      roomCode: 'CODE1',
      ts: T0,
    });
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(200);
    expect(((res.payload as any).messages as any[]).map((m: any) => m.id)).toEqual([
      'm1',
      'mA',
      'mB',
      'm3',
    ]);
  });

  test('ts-less docs are excluded from the page (orderBy contract preserved)', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    db.docs.set('rooms/room1/messages/m0', {
      senderName: 'علي',
      memberId: 'mem1',
      senderUid: 'uid1',
      text: 'بلا طابع زمني',
      roomCode: 'CODE1',
    });
    db.docs.set('rooms/room1/messages/m9', {
      senderName: 'خالد',
      memberId: 'mem2',
      senderUid: 'uid2',
      text: 'بلا طابع زمني أيضاً',
      roomCode: 'CODE1',
    });
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(200);
    expect(((res.payload as any).messages as any[]).map((m: any) => m.id)).toEqual([
      'm1',
      'm2',
      'm3',
    ]);
  });

  test('after cursor on a ts-less doc returns all ts docs (old startAt-less behaviour)', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    db.docs.set('rooms/room1/messages/m0', {
      senderName: 'علي',
      memberId: 'mem1',
      senderUid: 'uid1',
      text: 'بلا طابع زمني',
      roomCode: 'CODE1',
    });
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm0', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(200);
    expect(((res.payload as any).messages as any[]).map((m: any) => m.id)).toEqual([
      'm1',
      'm2',
      'm3',
    ]);
  });

  test('empty room stays empty', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    db.docs.delete('rooms/room1/messages/m1');
    db.docs.delete('rooms/room1/messages/m2');
    db.docs.delete('rooms/room1/messages/m3');
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(200);
    const p = res.payload as any;
    expect(p.messages).toEqual([]);
    expect(p.hasMore).toBe(false);
    expect(p.nextCursor).toBeNull();
  });

  test('a failed list read is a 500, never silent []', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    db.listErrorFor = (path) =>
      path === 'rooms/room1/messages'
        ? { status: 500, body: { error: { status: 'INTERNAL' } } }
        : null;
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(500);
    expect((res.payload as any).ok).toBe(false);
  });

});

describe('FIX5 H3 — membership leg 3 via list', () => {
  test('member without pointer entry is accepted via user-query when runQuery returns []', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    // uid2 is a plain member via mem2 (userId) with NO users/uid2/rooms
    // pointer entry, so legs 1-2 do not short-circuit and leg 3 runs.
    // (BUILD-FIX5-CLEANUP: the probe-line assertion is gone with the
    // probe; the behaviour — 200 + all three messages — is the pin.)
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid2',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(200);
    expect(((res.payload as any).messages as any[]).map((m: any) => m.id)).toEqual([
      'm1',
      'm2',
      'm3',
    ]);
  });

  test('non-member is still rejected when runQuery returns []', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid9',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(403);
  });

  test('leg-3 list failure is a 500, never a silent 403', async () => {
    const { db } = await buildDb();
    forceRunQueryEmpty(db);
    db.listErrorFor = (path) =>
      path === 'rooms/room1/members'
        ? { status: 500, body: { error: { status: 'INTERNAL' } } }
        : null;
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid2',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(500);
    expect((res.payload as any).ok).toBe(false);
  });
});

describe('FIX5 H3 — firestoreRestListAll follows nextPageToken', () => {
  test('250 docs across 3 pages are all returned', async () => {
    const db: FakeDb = newFakeDb();
    for (let i = 0; i < 250; i++) {
      db.docs.set(`rooms/room1/messages/m${String(i).padStart(3, '0')}`, {
        senderName: 'علي',
        text: `رسالة ${i}`,
        roomCode: 'CODE1',
        ts: new Date(T0.getTime() + i * 1000),
      });
    }
    const deps: FirestoreRestDeps = {
      fetchImpl: (await import('./helpers/chatapi-fake')).makeFakeFetch(db) as unknown as typeof fetch,
      accessToken: 'test-access-token',
      projectId: TEST_PROJECT,
    };
    // Dynamic import: firestoreRestListAll does not exist yet (RED) —
    // the static import would fail the whole file at load time and
    // mask the behavioural RED of the read tests above.
    const { firestoreRestListAll } = await import(
      '../functions/api/_lib/firestore-rest'
    );
    const docs = await firestoreRestListAll(deps, 'rooms/room1/messages');
    expect(docs.length).toBe(250);
    expect(docs[0]?.id).toBe('m000');
    expect(docs[249]?.id).toBe('m249');
  });

  test('empty collection returns [] without error', async () => {
    const db: FakeDb = newFakeDb();
    const deps: FirestoreRestDeps = {
      fetchImpl: (await import('./helpers/chatapi-fake')).makeFakeFetch(db) as unknown as typeof fetch,
      accessToken: 'test-access-token',
      projectId: TEST_PROJECT,
    };
    const { firestoreRestListAll } = await import(
      '../functions/api/_lib/firestore-rest'
    );
    const docs = await firestoreRestListAll(deps, 'rooms/room1/messages');
    expect(docs).toEqual([]);
  });
});

// FIX5 fake — orderBy-faithful runQuery. MOVED here verbatim from the
// deleted tests/chatapi-fix5-probe.test.ts in the fix-5 cleanup
// (BUILD-FIX5-CLEANUP): the orderBy-faithful fake is permanent, so
// these two pins stay. They run against this file's own buildDb, whose
// fixture (m1/m2/m3 with ts) matches the probe file's exactly.
describe('FIX5 fake — orderBy-faithful runQuery', () => {
  test('ts-less message docs are excluded (real Firestore behaviour)', async () => {
    const { db } = await buildDb();
    // A ts-less doc: under the old sort-as-0 fake it sorted FIRST and
    // was returned; real Firestore excludes it from an orderBy-ts query.
    db.docs.set('rooms/room1/messages/m0', {
      senderName: 'علي',
      memberId: 'mem1',
      senderUid: 'uid1',
      text: 'بلا طابع زمني',
      roomCode: 'CODE1',
    });
    db.docs.set('rooms/room1/messages/m9', {
      senderName: 'خالد',
      memberId: 'mem2',
      senderUid: 'uid2',
      text: 'بلا طابع زمني أيضاً',
      roomCode: 'CODE1',
    });
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, makeKv().kv)
    );
    expect(res.status).toBe(200);
    const p = res.payload as any;
    expect(p.messages.map((m: any) => m.id)).toEqual(['m1', 'm2', 'm3']);
    // The old sort-as-0 behaviour is gone: no ts-less doc ever appears,
    // even the one that would have sorted first.
    expect(p.messages[0].id).toBe('m1');
  });

  test('exclusion applies to every collection, not just messages', async () => {
    const { db } = await buildDb();
    db.docs.set('rooms/room1/members/memA', { status: 'approved', score: 2 });
    db.docs.set('rooms/room1/members/memB', { status: 'approved' });
    db.docs.set('rooms/room1/members/memC', { status: 'approved', score: 1 });
    const docs = await firestoreRestRunQuery(depsFor(db, makeKv().kv) as any, 'rooms/room1', {
      from: [{ collectionId: 'members' }],
      orderBy: [{ field: { fieldPath: 'score' }, direction: 'ASCENDING' }],
    });
    expect(docs.map((d) => d.id).sort()).toEqual(['memA', 'memC']);
    expect(docs.some((d) => d.id === 'memB')).toBe(false);
  });
});
