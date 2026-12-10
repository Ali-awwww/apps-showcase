// SPEC-FIX5-DIAG §4 — temporary live diagnostic for defect 6.
// The ordered live query returns 0 rows although docs exist; these tests
// pin the three diagnostic observations (scope strings, no-orderBy count,
// members-query count) that decide between H1 (docs lack ts), H2 (live
// scope differs) and H3 (runQuery systematically broken).
// Fake Firestore REST + fake KV; no network, no real credentials.
//
// Diagnostic lines carry the fixed tag `[ChatAPI-Diag room-messages]`
// and log ONLY counts/strings — never message contents, tokens, or uids.
// Every diagnostic line in source carries `// FIX5-DIAG — TEMPORARY,
// remove after diagnosis` and must be removed with the fix.
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { FIRESTORE_DATABASE_ID } from '../functions/api/_lib/firestore-rest';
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

const SECRET_TEXT = 'DIAG-SECRET-TEXT-7Q3Z';
const SECRET_SENDER = 'DIAG-SECRET-SENDER-7Q3Z';
const SECRET_BODY = 'DIAG-SECRET-BODY-7Q3Z';

// Same room/members/token fixture as the probe tests, but the messages
// are seeded per-test: ts-less docs make the ordered query return 0 rows
// (the live defect-6 shape), ts docs make it return rows.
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

function seedTsMessages(db: FakeDb) {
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
}

function seedTsLessMessages(db: FakeDb) {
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
}

function captureLog() {
  const lines: string[] = [];
  return { lines, log: (line: string) => lines.push(line) };
}

const diag = (l: string) => l.startsWith('[ChatAPI-Diag room-messages]');
const SCOPE_LINE =
  `[ChatAPI-Diag room-messages] scope roomId=room1 ` +
  `parent=projects/test-proj/databases/${FIRESTORE_DATABASE_ID}/documents/rooms/room1 ` +
  `databaseId=${FIRESTORE_DATABASE_ID} projectId=test-proj`;

describe('FIX5 diagnostic — scope, no-orderBy count, members count', () => {
  test('diag fires on 0 rows: scope line + no-orderBy count reveals the ts-less docs', async () => {
    const { db } = await buildDb();
    seedTsLessMessages(db);
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid1',
      { ...depsFor(db, makeKv().kv), log }
    );
    // The real response is unchanged: 200 + empty messages.
    expect(res.status).toBe(200);
    expect((res.payload as any).messages).toEqual([]);
    // The ordered probe line still says 0 rows.
    expect(
      lines.some(
        (l) =>
          l ===
          '[ChatAPI-Probe room-messages] messages roomId=room1 rowCount=0 limit=50 after=absent hasMore=false'
      )
    ).toBe(true);
    // Diagnostic lines come AFTER the real query's probe lines.
    const probeIdx = lines.findIndex((l) => l.includes('messages roomId=room1 rowCount=0'));
    const diagIdx = lines.findIndex(diag);
    expect(diagIdx).toBeGreaterThan(probeIdx);
    expect(lines.some((l) => l === SCOPE_LINE)).toBe(true);
    // Same parent, same limit, NO orderBy: the ts-less docs match.
    expect(
      lines.some(
        (l) =>
          l ===
          '[ChatAPI-Diag room-messages] noOrderByMessages roomId=room1 rowCount=2 limit=51'
      )
    ).toBe(true);
    // Members leg-3 shape: uid1 matches mem1.
    expect(
      lines.some(
        (l) =>
          l === '[ChatAPI-Diag room-messages] membersQuery roomId=room1 rowCount=1 limit=5'
      )
    ).toBe(true);
  });

  test('diag does NOT fire when the ordered query returns rows', async () => {
    const { db } = await buildDb();
    seedTsMessages(db);
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid1',
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(200);
    expect((res.payload as any).messages.map((m: any) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(lines.some(diag)).toBe(false);
  });

  test('diag members count is 0 when no member doc carries the caller uid', async () => {
    const { db } = await buildDb();
    seedTsLessMessages(db);
    // uid2 passes membership via the pointer leg on a userId-less legacy
    // doc (mem3), so no member doc carries userId == uid2.
    db.docs.set('rooms/room1/members/mem3', { status: 'approved', roomCode: 'CODE1' });
    db.docs.delete('rooms/room1/members/mem2');
    db.docs.set('users/uid2/rooms/room1', { memberId: 'mem3' });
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
    expect(
      lines.some(
        (l) =>
          l === '[ChatAPI-Diag room-messages] membersQuery roomId=room1 rowCount=0 limit=5'
      )
    ).toBe(true);
  });

  test('diag no-orderBy failure is logged as status/firestoreStatus, never the body', async () => {
    const { db } = await buildDb();
    seedTsLessMessages(db);
    // Fail ONLY the diagnostic no-orderBy messages runQuery. The real
    // read no longer uses runQuery (SPEC-FIX5 H3 — list-based), so the
    // diagnostic no-orderBy query is the FIRST messages runQuery now
    // (it was the second before the fix).
    let messagesCalls = 0;
    db.runQueryErrorFor = (c) => {
      if (c !== 'messages') return null;
      messagesCalls += 1;
      return messagesCalls === 1
        ? {
            status: 400,
            body: {
              error: { status: 'FAILED_PRECONDITION', message: `index link ${SECRET_BODY}` },
            },
          }
        : null;
    };
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid1',
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(200);
    expect(
      lines.some(
        (l) =>
          l ===
          '[ChatAPI-Diag room-messages] noOrderByMessages roomId=room1 error status=400 firestoreStatus=FAILED_PRECONDITION'
      )
    ).toBe(true);
    // The members diagnostic still runs after a no-orderBy failure.
    expect(
      lines.some(
        (l) =>
          l === '[ChatAPI-Diag room-messages] membersQuery roomId=room1 rowCount=1 limit=5'
      )
    ).toBe(true);
    for (const line of lines) {
      expect(line).not.toContain(SECRET_BODY);
    }
  });

  test('NEGATIVE: no diag line ever contains message contents, a token, or a uid', async () => {
    const { db, token, hash } = await buildDb();
    seedTsLessMessages(db);
    const { lines, log } = captureLog();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${token}`,
      { ...depsFor(db, makeKv().kv), log }
    );
    expect(res.status).toBe(200);
    // Non-vacuous: the read really did emit diagnostic lines.
    expect(lines.some(diag)).toBe(true);
    for (const line of lines.filter(diag)) {
      expect(line).not.toContain(SECRET_TEXT);
      expect(line).not.toContain(SECRET_SENDER);
      expect(line).not.toContain(token);
      expect(line).not.toContain(hash);
      expect(line).not.toContain('uid1');
      expect(line).not.toContain('uid2');
      expect(line).not.toContain('أهلاً');
      expect(line).not.toContain('صورة');
      expect(line).not.toContain('بلا طابع زمني');
    }
  });
});
