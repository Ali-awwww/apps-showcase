// SPEC-FIX4-1.0.0 defect 6 — GET /api/room-messages returned 200 with
// an EMPTY list live, although the room had messages. Two root causes:
// (1) the messages query (where roomCode == + orderBy ts) needs a
// composite index that does not exist, so Firestore rejects it with
// FAILED_PRECONDITION; (2) firestoreRestRunQuery swallowed ANY failed
// runQuery as [], so the rejection surfaced as 200 + empty.
// RED first: these tests FAIL on the pre-fix code.
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import {
  FirestoreRestError,
  firestoreRestGetDoc,
  firestoreRestList,
  firestoreRestRunQuery,
} from '../functions/api/_lib/firestore-rest';
import { createBotToken } from '../functions/api/bot-tokens';
import { handleNotify } from '../functions/api/notify';
import {
  TEST_ENV as ENV,
  TEST_PROJECT,
  guardDepsFor as depsFor,
  makeFakeFetch,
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
  db.docs.set('rooms/room1/members/mem2', {
    name: 'خالد',
    rank: 'عضو',
    status: 'approved',
    roomCode: 'CODE1',
    preAllowed: false,
    isCreator: false,
    userId: 'uid2',
    proofId: 'p2',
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
  db.docs.set('rooms/room1/messages/m2', {
    senderName: 'خالد',
    senderRank: 'عضو',
    memberId: 'mem2',
    senderUid: 'uid2',
    text: 'أهلاً',
    roomCode: 'CODE1',
    ts: T1,
  });
  db.docs.set('rooms/room1/messages/m3', {
    senderName: 'علي',
    senderRank: 'قائد',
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

function restDepsFor(db: FakeDb) {
  return {
    fetchImpl: makeFakeFetch(db) as unknown as typeof fetch,
    accessToken: 'test-access-token',
    projectId: TEST_PROJECT,
  };
}

const OLD_SHAPE = {
  from: [{ collectionId: 'messages' }],
  where: {
    fieldFilter: {
      field: { fieldPath: 'roomCode' },
      op: 'EQUAL',
      value: { stringValue: 'CODE1' },
    },
  },
  orderBy: [
    { field: { fieldPath: 'ts' }, direction: 'ASCENDING' },
    { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
  ],
  limit: 51,
};

const NEW_SHAPE = {
  from: [{ collectionId: 'messages' }],
  orderBy: [
    { field: { fieldPath: 'ts' }, direction: 'ASCENDING' },
    { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
  ],
  limit: 51,
};

const PRECONDITION_BODY = {
  error: {
    code: 400,
    status: 'FAILED_PRECONDITION',
    message: 'The query requires an index.',
  },
};

describe('defect 6 (a) — a failed messages list read is a 500, never 200 + empty', () => {
  test('list read 500 INTERNAL -> read returns 500', async () => {
    const { db } = await buildDb();
    // SPEC-FIX5 H3 — the read no longer uses runQuery: force the LIST
    // read to fail instead (same fail-closed 500).
    db.listErrorFor = (path) =>
      path === 'rooms/room1/messages' ? { status: 500, body: { error: { status: 'INTERNAL' } } } : null;
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(500);
    expect((res.payload as any).ok).toBe(false);
  });

  test('same failure via bot token -> 500 (the live report path)', async () => {
    const { db, token } = await buildDb();
    db.listErrorFor = (path) =>
      path === 'rooms/room1/messages' ? { status: 500, body: { error: { status: 'INTERNAL' } } } : null;
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 5 },
      `Bearer ${token}`,
      depsFor(db, kv)
    );
    expect(res.status).toBe(500);
  });
});

describe('defect 6 (b) — query shape against the index-faithful fake', () => {
  test('OLD shape (where roomCode == + orderBy ts) is rejected with FAILED_PRECONDITION', async () => {
    const { db } = await buildDb();
    let caught: unknown = null;
    try {
      await firestoreRestRunQuery(restDepsFor(db), 'rooms/room1', OLD_SHAPE);
    } catch (e) {
      caught = e;
    }
    expect(caught instanceof FirestoreRestError).toBe(true);
    expect((caught as FirestoreRestError).status).toBe(400);
    expect((caught as FirestoreRestError).firestoreStatus).toBe('FAILED_PRECONDITION');
  });

  test('NEW shape (no where, orderBy ts + __name__) returns the docs in ts order', async () => {
    const { db } = await buildDb();
    const docs = await firestoreRestRunQuery(restDepsFor(db), 'rooms/room1', NEW_SHAPE);
    expect(docs.map((d) => d.id)).toEqual(['m1', 'm2', 'm3']);
  });

  test('endpoint with the faithful fake returns all messages (old code: 200 + empty)', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
    expect(((res.payload as any).messages as any[]).map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });
});

describe('defect 6 (c) — messages without roomCode still read', () => {
  test('a message doc lacking roomCode is returned once the filter is dropped', async () => {
    const { db } = await buildDb();
    db.docs.set('rooms/room1/messages/m4', {
      senderName: 'علي',
      senderRank: 'قائد',
      memberId: 'mem1',
      senderUid: 'uid1',
      text: 'بلا رمز غرفة',
      ts: new Date(NOW + 1000),
    });
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
    expect(((res.payload as any).messages as any[]).map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
  });
});

describe('defect 6 (d) — a failed membership lookup is a 500, never a silent 403', () => {
  test('leg-3 members list fails -> 500 for a non-creator member', async () => {
    const { db } = await buildDb();
    // uid2 is a plain member via mem2 (userId) with NO users/uid2/rooms
    // pointer entry, so legs 1-2 do not short-circuit and leg 3 runs.
    // SPEC-FIX5 H3 — leg 3 no longer uses runQuery: force the LIST
    // read to fail instead (same fail-closed 500).
    db.listErrorFor = (path) =>
      path === 'rooms/room1/members' ? { status: 500, body: { error: { status: 'INTERNAL' } } } : null;
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', limit: 50 },
      'Bearer id-uid2',
      depsFor(db, kv)
    );
    expect(res.status).toBe(500);
    expect((res.payload as any).ok).toBe(false);
  });
});

describe('defect 6 — REST helpers fail closed', () => {
  function stubFetch(status: number, body: any) {
    return (async () => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    })) as unknown as typeof fetch;
  }

  test('firestoreRestRunQuery throws on a non-200 and on a non-array body', async () => {
    const deps500 = { fetchImpl: stubFetch(500, { error: { status: 'INTERNAL' } }), accessToken: 't', projectId: TEST_PROJECT };
    let status500 = -1;
    try {
      await firestoreRestRunQuery(deps500, 'rooms/room1', NEW_SHAPE);
    } catch (e) {
      status500 = (e as FirestoreRestError).status;
    }
    expect(status500).toBe(500);
    const depsBadBody = { fetchImpl: stubFetch(200, { not: 'an array' }), accessToken: 't', projectId: TEST_PROJECT };
    let threw = false;
    try {
      await firestoreRestRunQuery(depsBadBody, 'rooms/room1', NEW_SHAPE);
    } catch (e) {
      threw = e instanceof FirestoreRestError;
    }
    expect(threw).toBe(true);
  });

  test('firestoreRestGetDoc throws on 500 but still returns null on 404', async () => {
    const deps500 = { fetchImpl: stubFetch(500, { error: { status: 'INTERNAL' } }), accessToken: 't', projectId: TEST_PROJECT };
    let threw = false;
    try {
      await firestoreRestGetDoc(deps500, 'rooms/room1');
    } catch (e) {
      threw = e instanceof FirestoreRestError && (e as FirestoreRestError).status === 500;
    }
    expect(threw).toBe(true);
    const deps404 = { fetchImpl: stubFetch(404, { error: { status: 'NOT_FOUND' } }), accessToken: 't', projectId: TEST_PROJECT };
    expect(await firestoreRestGetDoc(deps404, 'rooms/nope')).toBeNull();
  });

  test('firestoreRestList throws on a non-200', async () => {
    const deps500 = { fetchImpl: stubFetch(500, { error: { status: 'INTERNAL' } }), accessToken: 't', projectId: TEST_PROJECT };
    let threw = false;
    try {
      await firestoreRestList(deps500, 'rooms/room1/members');
    } catch (e) {
      threw = e instanceof FirestoreRestError && (e as FirestoreRestError).status === 500;
    }
    expect(threw).toBe(true);
  });
});

describe('defect 6 — spot checks: other handlers fail closed too', () => {
  test('handleNotify with a failed message-doc read -> 500, not 404', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const base = makeFakeFetch(db) as unknown as typeof fetch;
    const wrapped = (async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? 'GET').toUpperCase() === 'GET' &&
        url.includes('/documents/rooms/room1/messages/m1') &&
        !url.includes('?pageSize=')
      ) {
        return { ok: false, status: 500, json: async () => ({ error: { status: 'INTERNAL' } }) };
      }
      return base(url, init);
    }) as unknown as typeof fetch;
    const res = await handleNotify(
      ENV,
      { roomId: 'room1', messageId: 'm1' },
      'Bearer id-uid1',
      { ...depsFor(db, kv), fetchImpl: wrapped }
    );
    expect(res.status).toBe(500);
  });

  test('createBotToken with a failed token-list read -> 500, not a silent cap bypass', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const base = makeFakeFetch(db) as unknown as typeof fetch;
    const wrapped = (async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? 'GET').toUpperCase() === 'GET' &&
        url.includes('/documents/users/uid1/botTokens') &&
        url.includes('?pageSize=')
      ) {
        return { ok: false, status: 500, json: async () => ({ error: { status: 'INTERNAL' } }) };
      }
      return base(url, init);
    }) as unknown as typeof fetch;
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      'Bearer id-uid1',
      { ...depsFor(db, kv), fetchImpl: wrapped }
    );
    expect(res.status).toBe(500);
  });
});
