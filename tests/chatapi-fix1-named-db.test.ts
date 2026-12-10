// SPEC-FIX1-1.0.0 defect 1 (RED first) — the server functions must talk
// to the NAMED Firestore database
// ai-studio-appsshowcase-c88ca0ec-1bfc-46ec-976e-4726fce9b74e, never
// databases/(default): this project has no (default) database, so the
// (default) URLs made every flag read miss and the read API answer 503.
import {
  FIRESTORE_DATABASE_ID,
  firestoreRestGetDoc,
  firestoreRestList,
  firestoreRestRunQuery,
} from '../functions/api/_lib/firestore-rest';
import { isChatApiFlagEnabled } from '../functions/api/_lib/notify-guard';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import {
  TEST_ENV as ENV,
  TEST_PROJECT,
  guardDepsFor,
  makeFakeFetch,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NAMED_DB = 'ai-studio-appsshowcase-c88ca0ec-1bfc-46ec-976e-4726fce9b74e';
const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);

function seedDb(db: FakeDb, flagOn = true) {
  db.docs.set('platformConfig/chatapi', { readApiEnabled: flagOn, webhooksEnabled: false });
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
  db.docs.set('rooms/room1/messages/m2', {
    senderName: 'علي',
    senderRank: 'قائد',
    memberId: 'mem1',
    senderUid: 'uid1',
    text: 'أهلاً',
    roomCode: 'CODE1',
    ts: new Date(NOW - 30000),
  });
}

describe('defect 1 — REST URLs use the named database', () => {
  test('the exported constant is the real named database id', () => {
    expect(FIRESTORE_DATABASE_ID).toBe(NAMED_DB);
  });

  test('firestoreRestGetDoc requests the named DB, never (default)', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          name: `projects/${TEST_PROJECT}/databases/${NAMED_DB}/documents/platformConfig/chatapi`,
          fields: { readApiEnabled: { booleanValue: true } },
        }),
      };
    }) as unknown as typeof fetch;
    const doc = await firestoreRestGetDoc(
      { fetchImpl, accessToken: 't', projectId: TEST_PROJECT },
      'platformConfig/chatapi'
    );
    expect(doc?.data.readApiEnabled).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(`databases/${NAMED_DB}/documents/platformConfig/chatapi`);
    expect(seen[0]).not.toContain('(default)');
  });

  test('firestoreRestRunQuery URL + parent use the named DB, never (default)', async () => {
    const seenUrls: string[] = [];
    const seenBodies: any[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seenUrls.push(url);
      seenBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return { ok: true, status: 200, json: async () => [] };
    }) as unknown as typeof fetch;
    const docs = await firestoreRestRunQuery(
      { fetchImpl, accessToken: 't', projectId: TEST_PROJECT },
      'rooms/room1',
      { from: [{ collectionId: 'members' }], limit: 5 }
    );
    expect(docs).toEqual([]);
    expect(seenUrls).toHaveLength(1);
    expect(seenUrls[0]).toContain(`databases/${NAMED_DB}/documents:runQuery`);
    expect(seenUrls[0]).not.toContain('(default)');
    expect(seenBodies[0].parent).toBe(
      `projects/${TEST_PROJECT}/databases/${NAMED_DB}/documents/rooms/room1`
    );
    expect(seenBodies[0].parent).not.toContain('(default)');
  });

  test('firestoreRestList requests the named DB, never (default)', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return { ok: true, status: 200, json: async () => ({ documents: [] }) };
    }) as unknown as typeof fetch;
    await firestoreRestList(
      { fetchImpl, accessToken: 't', projectId: TEST_PROJECT },
      'users/uid1/botTokens'
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(`databases/${NAMED_DB}/documents/users/uid1/botTokens`);
    expect(seen[0]).not.toContain('(default)');
  });

  test('fetchRoomMessagesPage with after: startAt referenceValue uses the named DB', async () => {
    const db = newFakeDb();
    seedDb(db);
    const { kv } = makeFakeKv();
    const seenBodies: any[] = [];
    const inner = makeFakeFetch(db);
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (init?.body) {
        try {
          seenBodies.push(JSON.parse(String(init.body)));
        } catch {
          // ignore
        }
      }
      return inner(url, init);
    }) as unknown as typeof fetch;
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1', after: 'm1', limit: 50 },
      'Bearer id-uid1',
      { ...guardDepsFor(db, kv), fetchImpl }
    );
    expect(res.status).toBe(200);
    expect((res.payload as any).messages.map((m: any) => m.id)).toEqual(['m2']);
    const msgQuery = seenBodies.find(
      (b) => b?.structuredQuery?.from?.[0]?.collectionId === 'messages'
    );
    expect(msgQuery).toBeDefined();
    const ref = msgQuery.structuredQuery.startAt.values[1].referenceValue as string;
    expect(ref).toBe(
      `projects/${TEST_PROJECT}/databases/${NAMED_DB}/documents/rooms/room1/messages/m1`
    );
    expect(ref).not.toContain('(default)');
  });

  test('isChatApiFlagEnabled finds the flag doc in the named DB (the exact live failure)', async () => {
    const db = newFakeDb();
    seedDb(db);
    const rest = {
      fetchImpl: makeFakeFetch(db) as unknown as typeof fetch,
      accessToken: 't',
      projectId: TEST_PROJECT,
    };
    expect(await isChatApiFlagEnabled(rest, 'readApiEnabled')).toBe(true);
    // Kill-switch preserved: missing doc -> false.
    const empty = newFakeDb();
    const emptyRest = {
      fetchImpl: makeFakeFetch(empty) as unknown as typeof fetch,
      accessToken: 't',
      projectId: TEST_PROJECT,
    };
    expect(await isChatApiFlagEnabled(emptyRest, 'readApiEnabled')).toBe(false);
  });

  test('handler level: flag ON + no auth header -> 401 (not 503); flag OFF -> 503', async () => {
    const db = newFakeDb();
    seedDb(db, true);
    const { kv } = makeFakeKv();
    const noAuth = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      null,
      guardDepsFor(db, kv)
    );
    expect(noAuth.status).toBe(401);
    expect((noAuth.payload as any).error).toBe('يلزم رمز صالح للقراءة.');

    const dbOff = newFakeDb();
    seedDb(dbOff, false);
    const { kv: kv2 } = makeFakeKv();
    const off = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      null,
      guardDepsFor(dbOff, kv2)
    );
    expect(off.status).toBe(503);
    expect((off.payload as any).error).toBe('واجهة القراءة متوقفة حالياً.');
  });
});
