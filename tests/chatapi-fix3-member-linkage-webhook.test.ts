// SPEC-FIX3-1.0.0 — defect 4 (plain-member linkage) + defect 5
// (webhook delivery) regression tests. TDD RED first: the pointer-leg
// cases, the plain-member notify case and the sender-webhook case FAIL
// on the fix-2 base and pass after the fix. The foreign-userId,
// missing-doc and removed cases are guards — they must stay rejected
// after the fix (a naive pointer implementation would accept them).
import { createBotToken } from '../functions/api/bot-tokens';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import { handleCreateWebhook } from '../functions/api/webhooks';
import { handleNotify } from '../functions/api/notify';
import { fanOutMessageWebhooks } from '../functions/api/_lib/webhook-fanout';
import {
  TEST_ENV as ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);

// Room created by uid1. Member docs + users/{uid}/rooms entries are
// added per-test to model the live linkage shapes.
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

function memberDoc(userId: string | null, status: string) {
  return {
    name: 'عضو',
    rank: 'عضو',
    status,
    roomCode: 'CODE1',
    preAllowed: false,
    isCreator: false,
    ...(userId !== null ? { userId } : {}),
    proofId: 'p',
    createdAt: T0,
    updatedAt: T0,
  };
}

// users/{uid}/rooms/{roomId} pointer entry, as the client syncs it.
function pointerEntry(memberId: string) {
  return {
    roomId: 'room1',
    roomName: 'غرفة الاختبار',
    role: 'member',
    roomCode: 'CODE1',
    memberId,
    memberName: 'عضو',
    rank: 'عضو',
    updatedAt: T0,
  };
}

function tokenFor(db: FakeDb, uid: string, roomId = 'room1') {
  const { kv } = makeFakeKv();
  return createBotToken(
    ENV,
    { name: 'رمز', rooms: [roomId] },
    `Bearer id-${uid}`,
    depsFor(db, kv)
  );
}

// guardDepsFor only maps id-uid1/id-uid2/id-uid9; extend it to uid3.
function depsFor(db: FakeDb, kv: any) {
  const base = guardDepsFor(db, kv);
  return {
    ...base,
    verifyIdToken: async (t: string) =>
      t === 'id-uid3'
        ? 'uid3'
        : await base.verifyIdToken(t),
  };
}

describe('FIX3 defect 4 — bot-token create: plain-member linkage', () => {
  test('1. pointer leg, member doc WITH userId -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'approved'));
    db.docs.set('users/uid2/rooms/room1', pointerEntry('mem2'));
    const res = await tokenFor(db, 'uid2');
    expect(res.status).toBe(200);
  });

  test('2. pointer leg, member doc WITHOUT userId -> 200 (live defect)', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem3', memberDoc(null, 'approved'));
    db.docs.set('users/uid3/rooms/room1', pointerEntry('mem3'));
    const res = await tokenFor(db, 'uid3');
    expect(res.status).toBe(200);
  });

  test('3. fallback leg, no pointer entry, doc WITH userId -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'approved'));
    const res = await tokenFor(db, 'uid2');
    expect(res.status).toBe(200);
  });

  test('4. creator still accepted -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const res = await tokenFor(db, 'uid1');
    expect(res.status).toBe(200);
  });

  test('5. non-member -> 400', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const res = await tokenFor(db, 'uid9');
    expect(res.status).toBe(400);
  });

  test("6. removed member via pointer -> 400", async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'removed'));
    db.docs.set('users/uid2/rooms/room1', pointerEntry('mem2'));
    const res = await tokenFor(db, 'uid2');
    expect(res.status).toBe(400);
  });

  test('7. pointer to a doc whose userId is ANOTHER uid -> 400', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'approved'));
    // uid9 forges an entry pointing at uid2's member doc.
    db.docs.set('users/uid9/rooms/room1', pointerEntry('mem2'));
    const res = await tokenFor(db, 'uid9');
    expect(res.status).toBe(400);
  });

  test('8. pointer to a missing member doc -> 400', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('users/uid2/rooms/room1', pointerEntry('mem_gone'));
    const res = await tokenFor(db, 'uid2');
    expect(res.status).toBe(400);
  });

  test('9. missing room -> 400', async () => {
    const db = newFakeDb();
    seedRoom(db);
    const res = await tokenFor(db, 'uid1', 'room_nope');
    expect(res.status).toBe(400);
  });

  test('10. userId-less pre-allowed doc does NOT accept a stranger with no pointer -> 400', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem3', memberDoc(null, 'approved'));
    const res = await tokenFor(db, 'uid9');
    expect(res.status).toBe(400);
  });

  test('11. pointer entry with a NON-string memberId is ignored; fallback still accepts -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'approved'));
    db.docs.set('users/uid2/rooms/room1', { ...pointerEntry('mem2'), memberId: 42 });
    const res = await tokenFor(db, 'uid2');
    // The malformed pointer must not crash or accept by itself; the
    // fallback leg accepts via the doc's userId.
    expect(res.status).toBe(200);
  });
});

describe('FIX3 defect 4 — pointer leg in the other three server paths', () => {
  test('12. webhook create: pointer member without userId -> 201', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem3', memberDoc(null, 'approved'));
    db.docs.set('users/uid3/rooms/room1', pointerEntry('mem3'));
    const { kv } = makeFakeKv();
    const res = await handleCreateWebhook(
      ENV,
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid3',
      { ...depsFor(db, kv), generateId: () => 'wh_fix3', generateSecret: () => 'whsec_fix3' }
    );
    expect(res.status).toBe(201);
  });

  test('13. room-messages read: pointer member without userId -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem3', memberDoc(null, 'approved'));
    db.docs.set('users/uid3/rooms/room1', pointerEntry('mem3'));
    const { kv } = makeFakeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid3',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
  });

  test('14. room-messages read: forger pointing at another uid doc -> 403', async () => {
    const db = newFakeDb();
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'approved'));
    db.docs.set('users/uid9/rooms/room1', pointerEntry('mem2'));
    const { kv } = makeFakeKv();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      'Bearer id-uid9',
      depsFor(db, kv)
    );
    expect(res.status).toBe(403);
  });
});

describe('FIX3 defect 5 — handleNotify accepts plain-member senders', () => {
  function seedNotify(db: FakeDb) {
    seedRoom(db);
    db.docs.set('rooms/room1/members/mem1', memberDoc('uid1', 'approved'));
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'approved'));
    // uid3: approved member whose doc carries NO userId (live shape).
    db.docs.set('rooms/room1/members/mem3', memberDoc(null, 'approved'));
    db.docs.set('users/uid3/rooms/room1', pointerEntry('mem3'));
    db.docs.set('rooms/room1/messages/msg3', {
      senderUid: 'uid3',
      senderName: 'عضو',
      senderRank: 'عضو',
      text: 'مرحباً',
      ts: T0,
      mentions: [],
    });
    db.docs.set('rooms/room1/messages/msg2', {
      senderUid: 'uid2',
      senderName: 'عضو',
      senderRank: 'عضو',
      text: 'مرحباً',
      ts: T0,
      mentions: [],
    });
  }

  test('15. notify: plain-member sender via pointer WITHOUT userId -> 200', async () => {
    const db = newFakeDb();
    seedNotify(db);
    const { kv } = makeFakeKv();
    const res = await handleNotify(
      ENV,
      { roomId: 'room1', messageId: 'msg3' },
      'Bearer id-uid3',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
  });

  test('16. notify: plain-member sender via pointer WITH userId -> 200', async () => {
    const db = newFakeDb();
    seedNotify(db);
    db.docs.set('users/uid2/rooms/room1', pointerEntry('mem2'));
    const { kv } = makeFakeKv();
    const res = await handleNotify(
      ENV,
      { roomId: 'room1', messageId: 'msg2' },
      'Bearer id-uid2',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
  });

  test('17. notify: creator sender with no member doc at all -> 200', async () => {
    const db = newFakeDb();
    seedRoom(db);
    // Creator uid1 has no member doc here; the message is theirs.
    const { kv } = makeFakeKv();
    const res = await handleNotify(
      ENV,
      { roomId: 'room1', messageId: 'm1' },
      'Bearer id-uid1',
      depsFor(db, kv)
    );
    expect(res.status).toBe(200);
  });

  test('18. notify: non-member sender -> 403', async () => {
    const db = newFakeDb();
    seedNotify(db);
    db.docs.set('rooms/room1/messages/msg9', {
      senderUid: 'uid9',
      senderName: 'غريب',
      senderRank: 'عضو',
      text: 'مرحباً',
      ts: T0,
      mentions: [],
    });
    const { kv } = makeFakeKv();
    const res = await handleNotify(
      ENV,
      { roomId: 'room1', messageId: 'msg9' },
      'Bearer id-uid9',
      depsFor(db, kv)
    );
    expect(res.status).toBe(403);
  });

  test('19. notify: plain-member sender reaches fan-out incl. own webhook', async () => {
    const db = newFakeDb();
    seedNotify(db);
    // uid3's own webhook, scoped to room1. Its member doc has NO
    // userId, so only the sender-direct leg can reach it.
    db.docs.set('users/uid3/webhooks/wh3', {
      url: 'https://example.com/uid3-hook',
      rooms: ['room1'],
      enabled: true,
      status: 'active',
      consecutiveFailures: 0,
    });
    db.docs.set('webhookSecrets/wh3', { secret: 'whsec-3' });
    const { kv } = makeFakeKv();
    const delivered: string[] = [];
    const res = await handleNotify(
      ENV,
      { roomId: 'room1', messageId: 'msg3' },
      'Bearer id-uid3',
      {
        ...depsFor(db, kv),
        deliverFetch: (async (url: string) => {
          delivered.push(url);
          return { status: 200 };
        }) as unknown as typeof fetch,
        sleep: async () => {},
      }
    );
    expect(res.status).toBe(200);
    expect(delivered).toEqual(['https://example.com/uid3-hook']);
    const webhooks = res.payload.webhooks as any;
    expect(webhooks.attempted).toBe(1);
    expect(webhooks.delivered).toBe(1);
  });
});

describe('FIX3 defect 5 — fan-out includes the sender, skips the rest', () => {
  function seedFanout(db: FakeDb) {
    db.docs.set('rooms/room1', { name: 'غرفة الاختبار', code: 'CODE1', creatorUid: 'uid1' });
    db.docs.set('rooms/room1/members/mem1', memberDoc('uid1', 'approved'));
    db.docs.set('rooms/room1/members/mem2', memberDoc('uid2', 'approved'));
    db.docs.set('rooms/room1/members/mem9', memberDoc('uid9', 'removed'));
    const hook = (url: string, rooms: string[], extra: Record<string, unknown> = {}) => ({
      url,
      rooms,
      enabled: true,
      status: 'active',
      consecutiveFailures: 0,
      ...extra,
    });
    // Sender's own webhook — must now deliver.
    db.docs.set('users/uid1/webhooks/whSelf', hook('https://example.com/self', ['room1']));
    db.docs.set('webhookSecrets/whSelf', { secret: 's-self' });
    // Another approved member's webhook — delivers.
    db.docs.set('users/uid2/webhooks/whOther', hook('https://example.com/other', ['room1']));
    db.docs.set('webhookSecrets/whOther', { secret: 's-other' });
    // Skipped: other room, disabled, paused, removed member's.
    db.docs.set('users/uid2/webhooks/whOtherRoom', hook('https://example.com/other-room', ['roomX']));
    db.docs.set('webhookSecrets/whOtherRoom', { secret: 's-x' });
    db.docs.set('users/uid2/webhooks/whDisabled', hook('https://example.com/disabled', ['room1'], { enabled: false }));
    db.docs.set('webhookSecrets/whDisabled', { secret: 's-d' });
    db.docs.set('users/uid2/webhooks/whPaused', hook('https://example.com/paused', ['room1'], { status: 'paused' }));
    db.docs.set('webhookSecrets/whPaused', { secret: 's-p' });
    db.docs.set('users/uid9/webhooks/whRemoved', hook('https://example.com/removed', ['room1']));
    db.docs.set('webhookSecrets/whRemoved', { secret: 's-r' });
  }

  test('20. sender + other member deliver; other-room/disabled/paused/removed skipped', async () => {
    const db = newFakeDb();
    seedFanout(db);
    const { kv } = makeFakeKv();
    const delivered: string[] = [];
    const res = await fanOutMessageWebhooks(
      guardDepsFor(db, kv) as any,
      kv,
      'room1',
      'غرفة الاختبار',
      { id: 'm1', senderName: 'علي', senderUid: 'uid1', senderRank: 'قائد', text: 'hi', ts: T0, mentions: [] },
      {
        deliverFetch: (async (url: string) => {
          delivered.push(url);
          return { status: 200 };
        }) as unknown as typeof fetch,
        sleep: async () => {},
        nowMs: NOW,
      }
    );
    expect(delivered.sort()).toEqual([
      'https://example.com/other',
      'https://example.com/self',
    ]);
    expect(res.attempted).toBe(2);
    expect(res.delivered).toBe(2);
    expect(res.failed).toBe(0);
  });

  test('21. sender webhook delivered exactly once (member scan + sender leg deduped)', async () => {
    const db = newFakeDb();
    seedFanout(db);
    const { kv } = makeFakeKv();
    let calls = 0;
    await fanOutMessageWebhooks(
      guardDepsFor(db, kv) as any,
      kv,
      'room1',
      'غرفة الاختبار',
      { id: 'm1', senderName: 'علي', senderUid: 'uid1', senderRank: 'قائد', text: 'hi', ts: T0, mentions: [] },
      {
        deliverFetch: (async (url: string) => {
          if (url === 'https://example.com/self') calls++;
          return { status: 200 };
        }) as unknown as typeof fetch,
        sleep: async () => {},
        nowMs: NOW,
      }
    );
    expect(calls).toBe(1);
  });
});
