// SPEC-FIX5 §6 Outcome B — temporary server-side logging probe for the
// room-messages read path + orderBy-faithful test fake.
// Fake Firestore REST + fake KV; no network, no real credentials.
//
// The probe logs ONLY counts/status/shape (never message contents,
// tokens, or uids) with the fixed tag `[ChatAPI-Probe room-messages]`.
// Every probe line in source carries `// FIX5-PROBE — TEMPORARY,
// remove after diagnosis` and must be removed after live observation.
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import { firestoreRestRunQuery } from '../functions/api/_lib/firestore-rest';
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

// Distinctive strings for the privacy test — if any probe line ever
// carried message contents, a token, or a uid, these assertions fail.
const SECRET_TEXT = 'PROBE-SECRET-TEXT-7Q3Z';
const SECRET_SENDER = 'PROBE-SECRET-SENDER-7Q3Z';
const SECRET_BODY = 'PROBE-SECRET-BODY-7Q3Z';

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

function captureLog() {
  const lines: string[] = [];
  return { lines, log: (line: string) => lines.push(line) };
}

describe('FIX5 probe — membership leg, list shape, row count', () => {
  test('normal creator read emits all three probe facts', async () => {
    const { db } = await buildDb();
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid1',
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(200);
    expect(lines.some((l) => l.includes('[ChatAPI-Probe room-messages]'))).toBe(true);
    expect(
      lines.some((l) => l === '[ChatAPI-Probe room-messages] membership roomId=room1 leg=creator')
    ).toBe(true);
    expect(
      lines.some(
        (l) =>
          l ===
          '[ChatAPI-Probe room-messages] list roomId=room1 collectionId=messages pageSize=100'
      )
    ).toBe(true);
    expect(
      lines.some(
        (l) =>
          l ===
          '[ChatAPI-Probe room-messages] messages roomId=room1 rowCount=3 limit=50 after=absent hasMore=false'
      )
    ).toBe(true);
  });

  test('probe reports leg=member-pointer for a plain member via the pointer leg', async () => {
    const { db } = await buildDb();
    db.docs.set('users/uid2/rooms/room1', { memberId: 'mem2' });
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid2',
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(200);
    expect(
      lines.some(
        (l) => l === '[ChatAPI-Probe room-messages] membership roomId=room1 leg=member-pointer'
      )
    ).toBe(true);
  });

  test('probe reports leg=user-query when no pointer entry exists', async () => {
    const { db } = await buildDb();
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid2',
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(200);
    expect(
      lines.some(
        (l) => l === '[ChatAPI-Probe room-messages] membership roomId=room1 leg=user-query'
      )
    ).toBe(true);
  });

  test('probe reports leg=none on a rejected caller (403)', async () => {
    const { db } = await buildDb();
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid9',
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(403);
    expect(
      lines.some((l) => l === '[ChatAPI-Probe room-messages] membership roomId=room1 leg=none')
    ).toBe(true);
  });

  test('probe with after reports after=present (no startAt anymore — list + index paging)', async () => {
    const { db } = await buildDb();
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm2', limit: 50 },
      'Bearer id-uid1',
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(200);
    expect(
      lines.some((l) =>
        l.includes(
          'list roomId=room1 collectionId=messages pageSize=100'
        )
      )
    ).toBe(true);
    expect(
      lines.some((l) =>
        l.includes('messages roomId=room1 rowCount=3 limit=50 after=present hasMore=false')
      )
    ).toBe(true);
  });

  test('NEGATIVE: no probe line ever contains message contents, a token, or a uid', async () => {
    const { db, token, hash } = await buildDb();
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${token}`,
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(200);
    // Non-vacuous: the read really did log.
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.every((l) => l.startsWith('[ChatAPI-Probe room-messages]'))).toBe(true);
    for (const line of lines) {
      expect(line).not.toContain(SECRET_TEXT);
      expect(line).not.toContain(SECRET_SENDER);
      expect(line).not.toContain(token);
      expect(line).not.toContain(hash);
      expect(line).not.toContain('uid1');
      expect(line).not.toContain('uid2');
      expect(line).not.toContain('أهلاً');
      expect(line).not.toContain('صورة');
    }
  });

  test('probe logs FirestoreRestError status/firestoreStatus (no body) when the list read fails', async () => {
    const { db } = await buildDb();
    // SPEC-FIX5 H3 — the read no longer uses runQuery: force the LIST
    // read to fail instead (same 500 + same error probe line shape).
    db.listErrorFor = (path) =>
      path === 'rooms/room1/messages'
        ? {
            status: 400,
            body: {
              error: {
                status: 'FAILED_PRECONDITION',
                message: `index link ${SECRET_BODY}`,
              },
            },
          }
        : null;
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid1',
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(500);
    expect(
      lines.some(
        (l) =>
          l ===
          '[ChatAPI-Probe room-messages] messages roomId=room1 error status=400 firestoreStatus=FAILED_PRECONDITION'
      )
    ).toBe(true);
    for (const line of lines) {
      expect(line).not.toContain(SECRET_BODY);
    }
  });
});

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
