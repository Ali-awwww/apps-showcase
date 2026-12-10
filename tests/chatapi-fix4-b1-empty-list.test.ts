// REVIEW-FIX4 B1 — `firestoreRestList` threw on a legitimately EMPTY
// collection: ListDocumentsResponse.documents is a proto3 repeated field
// and serializers OMIT empty repeated fields, so a successful list of an
// empty collection is HTTP 200 with `{}` — no `documents` key. The old
// code required `documents` to be an array and threw FirestoreRestError
// (HTTP 200) on that success: no user could create a first bot token,
// and nearly every notify 500'd (any member/sender with zero webhooks).
// RED first: these tests FAIL on the pre-fix code (with the fake now
// emitting the real `200 {}` shape for empty lists).
import {
  FirestoreRestError,
  firestoreRestList,
} from '../functions/api/_lib/firestore-rest';
import { createBotToken, revokeBotToken } from '../functions/api/bot-tokens';
import { handleNotify } from '../functions/api/notify';
import { handleCreateWebhook } from '../functions/api/webhooks';
import {
  TEST_ENV as ENV,
  TEST_PROJECT,
  guardDepsFor as depsFor,
  makeFakeFetch,
  makeFakeKv as makeKv,
  newFakeDb,
  wireDoc as fakeWireDoc,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);

function stubFetch(status: number, body: any) {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as unknown as typeof fetch;
}

function restDepsFor(db: FakeDb) {
  return {
    fetchImpl: makeFakeFetch(db) as unknown as typeof fetch,
    accessToken: 'test-access-token',
    projectId: TEST_PROJECT,
  };
}

describe('B1 (a) — firestoreRestList on the real empty-list wire shape', () => {
  test('HTTP 200 {} (missing documents) returns [] — no throw', async () => {
    const deps = {
      fetchImpl: stubFetch(200, {}),
      accessToken: 't',
      projectId: TEST_PROJECT,
    };
    expect(await firestoreRestList(deps, 'users/uid1/botTokens')).toEqual([]);
  });

  test('HTTP 200 with a present-but-non-array documents still throws', async () => {
    const deps = {
      fetchImpl: stubFetch(200, { documents: 'not-an-array' }),
      accessToken: 't',
      projectId: TEST_PROJECT,
    };
    let threw = false;
    try {
      await firestoreRestList(deps, 'users/uid1/botTokens');
    } catch (e) {
      threw = e instanceof FirestoreRestError;
    }
    expect(threw).toBe(true);
  });

  test('HTTP 200 with a documents array still returns the docs', async () => {
    const doc = fakeWireDoc('users/uid1/botTokens/tok1', {
      name: 'رمز',
      revoked: false,
    });
    const deps = {
      fetchImpl: stubFetch(200, { documents: [doc] }),
      accessToken: 't',
      projectId: TEST_PROJECT,
    };
    const docs = await firestoreRestList(deps, 'users/uid1/botTokens');
    expect(docs.map((d) => d.id)).toEqual(['tok1']);
    expect(docs[0]?.data.name).toBe('رمز');
  });
});

describe('B1 (b) — first bot token creation succeeds with zero existing tokens', () => {
  test('createBotToken for a fresh user (empty botTokens list) -> 200 + token', async () => {
    const db: FakeDb = newFakeDb();
    db.docs.set('platformConfig/chatapi', { readApiEnabled: true });
    db.docs.set('rooms/room1', {
      name: 'غرفة الاختبار',
      code: 'CODE1',
      creatorUid: 'uid1',
      createdAt: T0,
    });
    db.docs.set('rooms/room1/members/mem1', {
      name: 'علي',
      status: 'approved',
      isCreator: true,
      userId: 'uid1',
      createdAt: T0,
    });
    // NOTE: no users/uid1/botTokens/* docs exist — the live list is
    // HTTP 200 {} and the fake now emits exactly that shape.
    const { kv } = makeKv();
    const res = await createBotToken(
      ENV,
      { name: 'رمز', rooms: ['room1'] },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
    expect(typeof (res.payload as any).token).toBe('string');
    expect(((res.payload as any).token as string).startsWith('chat_')).toBe(true);
  });
});

describe('B1 (c) — notify succeeds in a webhook-less room', () => {
  test('handleNotify with webhooksEnabled ON and zero webhooks anywhere -> 200, zero deliveries', async () => {
    const db: FakeDb = newFakeDb();
    db.docs.set('platformConfig/chatapi', { readApiEnabled: true, webhooksEnabled: true });
    db.docs.set('rooms/room1', { name: 'غرفة الاختبار', creatorUid: 'uid1', code: 'CODE1' });
    db.docs.set('rooms/room1/members/mem1', { userId: 'uid1', status: 'approved' });
    db.docs.set('rooms/room1/members/mem2', { userId: 'uid2', status: 'approved' });
    db.docs.set('rooms/room1/messages/m1', {
      senderUid: 'uid1',
      senderName: 'علي',
      senderRank: 'قائد',
      text: 'مرحباً',
      ts: T0,
      mentions: [],
    });
    // NOTE: no users/*/webhooks/* docs exist — every fan-out list is
    // HTTP 200 {} on the live wire shape.
    const { kv } = makeKv();
    const res = await handleNotify(
      ENV,
      { roomId: 'room1', messageId: 'm1' },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
    expect((res.payload as any).ok).toBe(true);
    expect((res.payload as any).webhooks).toEqual({
      attempted: 0,
      delivered: 0,
      failed: 0,
      paused: [],
    });
  });
});

describe('B1 — the fake itself emits the real wire shape', () => {
  test('fake list of an empty collection answers 200 {} (no documents key)', async () => {
    const db: FakeDb = newFakeDb();
    const fetchImpl = makeFakeFetch(db) as unknown as typeof fetch;
    const res = await fetchImpl(
      `https://firestore.googleapis.com/v1/projects/${TEST_PROJECT}/databases/x/documents/users/uid1/botTokens?pageSize=100`,
      { method: 'GET' }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({});
    expect('documents' in body).toBe(false);
  });
});

describe('N5 — FirestoreRestError message carries the Firestore status', () => {
  test('400 FAILED_PRECONDITION surfaces in the message, not just the field', async () => {
    const deps = {
      fetchImpl: stubFetch(400, {
        error: { code: 400, status: 'FAILED_PRECONDITION', message: 'index' },
      }),
      accessToken: 't',
      projectId: TEST_PROJECT,
    };
    let caught: unknown = null;
    try {
      await firestoreRestList(deps, 'users/uid1/botTokens');
    } catch (e) {
      caught = e;
    }
    expect(caught instanceof FirestoreRestError).toBe(true);
    expect((caught as FirestoreRestError).firestoreStatus).toBe('FAILED_PRECONDITION');
    expect((caught as Error).message).toContain('FAILED_PRECONDITION');
  });
});

describe('N2 — write failures are no longer answered as success', () => {
  test('revokeBotToken with a failed user-doc patch -> 503, not 200 revoked:true', async () => {
    const db: FakeDb = newFakeDb();
    db.docs.set('users/uid1/botTokens/tok1', {
      name: 'رمز',
      tokenHash: 'deadbeef',
      revoked: false,
      createdAt: T0,
    });
    const { kv } = makeKv();
    const base = makeFakeFetch(db) as unknown as typeof fetch;
    const wrapped = (async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? 'GET').toUpperCase() === 'PATCH' &&
        url.includes('/documents/users/uid1/botTokens/tok1')
      ) {
        return { ok: false, status: 500, json: async () => ({ error: { status: 'INTERNAL' } }) };
      }
      return base(url, init);
    }) as unknown as typeof fetch;
    const res = await revokeBotToken(ENV, { tokenId: 'tok1' }, 'Bearer id-uid1', {
      ...depsFor(db, kv),
      fetchImpl: wrapped,
    });
    expect(res.status).toBe(503);
    expect((res.payload as any).ok).toBe(false);
  });

  test('handleCreateWebhook with a failed webhook-doc create -> 503 and no secret returned', async () => {
    const db: FakeDb = newFakeDb();
    db.docs.set('rooms/room1', { creatorUid: 'uid1', code: 'CODE1', name: 'غرفة الاختبار' });
    db.docs.set('rooms/room1/members/mem1', { userId: 'uid1', status: 'approved' });
    db.docs.set('platformConfig/chatapi', { webhooksEnabled: true });
    const { kv } = makeKv();
    const base = makeFakeFetch(db) as unknown as typeof fetch;
    const wrapped = (async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? 'GET').toUpperCase() === 'POST' &&
        url.includes('/documents/users/uid1/webhooks') &&
        url.includes('?documentId=')
      ) {
        return { ok: false, status: 500, json: async () => ({ error: { status: 'INTERNAL' } }) };
      }
      return base(url, init);
    }) as unknown as typeof fetch;
    const res = await handleCreateWebhook(
      ENV,
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid1',
      {
        ...depsFor(db, kv),
        fetchImpl: wrapped,
        generateId: () => 'wh_test1',
        generateSecret: () => 'whsec_test-secret',
      }
    );
    expect(res.status).toBe(503);
    expect((res.payload as any).secret).toBe(undefined);
  });
});
