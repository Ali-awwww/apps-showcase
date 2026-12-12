// SPEC-ROOMMSGS-1.0.0 §4 — fail-open rate limiter (TDD RED first).
// Root cause: the Cloudflare free-tier KV write quota (1,000/day,
// error code 10048) is exhausted, and checkCoarseRateLimit /
// beginWriteOp fail CLOSED on any KV exception -> 429 on every read
// and send. These tests pin fail-open: a throwing KV must never brick
// reads/sends, while the real limits (2 s / 100 per day / 20 per min)
// still bite when KV works. Fake KV only; no network, no secrets.
import { checkCoarseRateLimit, sha256Hex } from '../functions/api/_lib/notify-guard';
import {
  fetchRoomMessagesPage,
  handleSendMessage,
  MESSAGE_BURST_PER_MINUTE,
} from '../functions/api/_lib/room-messages';
import {
  TEST_ENV as ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);
const TOK1 = 'chat_tok-uid1';
const DAY = '2026-05-28'; // damascusDayString(NOW), as in chatapi-writeapi test 17.

function throwingKv(): any {
  const err = () => {
    throw new Error(
      'your account has reached the free usage limit for this operation for today [code: 10048]'
    );
  };
  return { get: async () => err(), put: async () => err(), delete: async () => err() };
}

async function seedWorld() {
  const db = newFakeDb();
  db.docs.set('platformConfig/chatapi', {
    readApiEnabled: true,
    writeApiEnabled: true,
    webhooksEnabled: false,
  });
  db.docs.set('rooms/room1', {
    name: 'غرفة الاختبار',
    code: 'CODE1',
    creatorUid: 'uid1',
    createdAt: T0,
  });
  db.docs.set('rooms/room1/members/mem1', {
    name: 'معاذ',
    status: 'approved',
    userId: 'uid1',
    roomCode: 'CODE1',
    isCreator: true,
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('users/uid1/rooms/room1', {
    roomId: 'room1',
    memberId: 'mem1',
    memberName: 'معاذ',
    roomCode: 'CODE1',
    updatedAt: T0,
  });
  db.docs.set('users/uid1', { username: 'muadh', status: 'active' });
  const hash = await sha256Hex(TOK1);
  db.docs.set(`botTokens/${hash}`, {
    uid: 'uid1',
    tokenId: 'tok-uid1',
    rooms: ['room1'],
    revoked: false,
    lastUsedAt: null,
  });
  db.docs.set('rooms/room1/messages/m1', {
    senderName: 'معاذ',
    memberId: 'mem1',
    senderUid: 'uid1',
    text: 'رسالة موجودة',
    roomCode: 'CODE1',
    ts: T0,
  });
  return db;
}

function sendDeps(db: FakeDb, kv: any, nowMs: number) {
  return {
    ...guardDepsFor(db, kv, nowMs),
    deliverFetch: (async () => ({ status: 200 })) as unknown as typeof fetch,
    sleep: async () => {},
  } as any;
}

describe('ROOMMSGS §4 — checkCoarseRateLimit fails open on KV errors', () => {
  test('1. kv.get throwing -> allowed:true', async () => {
    const res = await checkCoarseRateLimit(throwingKv(), 'lastpoll:x', NOW);
    expect(res).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  test('2. kv.put throwing (stale stored value, rewrite due) -> allowed:true', async () => {
    const kv = {
      get: async () => String(NOW - 31 * 60 * 1000),
      put: async () => {
        throw new Error('quota [code: 10048]');
      },
    };
    const res = await checkCoarseRateLimit(kv, 'lastpoll:x', NOW);
    expect(res).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  test('3. fresh stored value (within 2 s), working KV -> still allowed:false, retryAfter >= 1', async () => {
    const { kv } = makeFakeKv();
    await kv.put('lastpoll:x', String(NOW - 1000));
    const res = await checkCoarseRateLimit(kv, 'lastpoll:x', NOW);
    expect(res.allowed).toBe(false);
    expect(res.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  test('4. timestamp rewritten on every allowed request (no 30-min stale window)', async () => {
    const tenMin = makeFakeKv();
    await tenMin.kv.put('lastpoll:x', String(NOW - 10 * 60 * 1000));
    tenMin.puts.length = 0;
    const res10 = await checkCoarseRateLimit(tenMin.kv, 'lastpoll:x', NOW);
    expect(res10.allowed).toBe(true);
    expect(tenMin.puts).toEqual(['lastpoll:x']);

    const thirtyOneMin = makeFakeKv();
    await thirtyOneMin.kv.put('lastpoll:x', String(NOW - 31 * 60 * 1000));
    thirtyOneMin.puts.length = 0;
    const res31 = await checkCoarseRateLimit(thirtyOneMin.kv, 'lastpoll:x', NOW);
    expect(res31.allowed).toBe(true);
    expect(thirtyOneMin.puts).toEqual(['lastpoll:x']);
  });

  test('4b. 2s spacing holds continuously, not just after a rewrite', async () => {
    const { kv } = makeFakeKv();
    expect((await checkCoarseRateLimit(kv, 'k', NOW)).allowed).toBe(true);
    expect((await checkCoarseRateLimit(kv, 'k', NOW + 1000)).allowed).toBe(false);
    expect((await checkCoarseRateLimit(kv, 'k', NOW + 2500)).allowed).toBe(true);
    // Regression: with the old 30-min cadence this was allowed, because
    // `last` still held NOW. The +2500 write must make +3000 reject.
    expect((await checkCoarseRateLimit(kv, 'k', NOW + 3000)).allowed).toBe(false);
    expect((await checkCoarseRateLimit(kv, 'k', NOW + 4500)).allowed).toBe(true);
    // A future stored timestamp (clock skew) does not block.
    await kv.put('k', String(NOW + 60_000));
    expect((await checkCoarseRateLimit(kv, 'k', NOW + 5000)).allowed).toBe(true);
  });

  test('4c. burst 2 allows poll + recovery refetch, third read blocked', async () => {
    const { kv } = makeFakeKv();
    const opts = { burst: 2 };
    expect((await checkCoarseRateLimit(kv, 'k', NOW, opts)).allowed).toBe(true);
    expect((await checkCoarseRateLimit(kv, 'k', NOW + 100, opts)).allowed).toBe(true);
    expect((await checkCoarseRateLimit(kv, 'k', NOW + 200, opts)).allowed).toBe(false);
    expect((await checkCoarseRateLimit(kv, 'k', NOW + 2100, opts)).allowed).toBe(true);
  });
});

describe('ROOMMSGS §4 — beginWriteOp fails open on KV errors', () => {
  test('5. throwing KV at the daily-cap read -> send proceeds (201)', async () => {
    const db = await seedWorld();
    const res = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'رغم عطل KV' },
      `Bearer ${TOK1}`,
      sendDeps(db, throwingKv(), NOW)
    );
    expect(res.status).toBe(201);
    expect((res.payload as any).ok).toBe(true);
  });

  test('6. throwing KV at the burst get/put -> send proceeds (201)', async () => {
    // Same throwing KV covers the burst get and put too (both throw);
    // a KV that only fails the burst put is covered by the same path:
    // the interval check fails open, the daily-cap read fails open,
    // the burst get fails open, the burst put fails open.
    const db = await seedWorld();
    const kv = {
      get: async (k: string) => {
        if (k.startsWith('sendburst:')) throw new Error('quota [code: 10048]');
        return null;
      },
      put: async (k: string) => {
        if (k.startsWith('sendburst:')) throw new Error('quota [code: 10048]');
      },
      delete: async () => {},
    };
    const res = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'رغم عطل الاندفاع' },
      `Bearer ${TOK1}`,
      sendDeps(db, kv, NOW)
    );
    expect(res.status).toBe(201);
  });

  test('7a. working KV: burst count >= 20 -> still 429', async () => {
    const db = await seedWorld();
    const fake = makeFakeKv();
    const burstKey = `sendburst:${await sha256Hex('bot:tok-uid1:room1')}:${Math.floor(NOW / 60000)}`;
    await fake.kv.put(burstKey, String(MESSAGE_BURST_PER_MINUTE));
    const res = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'واحدة زائدة' },
      `Bearer ${TOK1}`,
      sendDeps(db, fake.kv, NOW)
    );
    expect(res.status).toBe(429);
    expect((res.payload as any).error).toBe(
      'أرسلت رسائل كثيرة خلال دقيقة — انتظر قليلاً ثم أعد المحاولة.'
    );
  });

  test('7b. working KV: daily count >= 1000 -> still 429', async () => {
    const db = await seedWorld();
    const fake = makeFakeKv();
    const dailyKey = `writes:${await sha256Hex(TOK1)}:${DAY}`;
    await fake.kv.put(dailyKey, '1000');
    const res = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'واحدة زائدة' },
      `Bearer ${TOK1}`,
      sendDeps(db, fake.kv, NOW)
    );
    expect(res.status).toBe(429);
    expect((res.payload as any).error).toBe(
      'وصلت إلى الحد اليومي للإرسال (1000 رسالة). حاول غداً.'
    );
  });

  test('7c. working KV: second send < 2 s -> still 429', async () => {
    const db = await seedWorld();
    const fake = makeFakeKv();
    const first = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'أولى' },
      `Bearer ${TOK1}`,
      sendDeps(db, fake.kv, NOW)
    );
    expect(first.status).toBe(201);
    const fast = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'سريعة' },
      `Bearer ${TOK1}`,
      sendDeps(db, fake.kv, NOW + 1000)
    );
    expect(fast.status).toBe(429);
    expect(fast.retryAfterSeconds).toBe(1);
  });
});

describe('ROOMMSGS §5 acceptance 1 — read path with a quota-blocked KV', () => {
  test('8. GET /api/room-messages with throwing KV -> 200, messages returned', async () => {
    const db = await seedWorld();
    const res = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${TOK1}`,
      guardDepsFor(db, throwingKv(), NOW)
    );
    expect(res.status).toBe(200);
    const payload = res.payload as any;
    expect(payload.ok).toBe(true);
    expect(Array.isArray(payload.messages)).toBe(true);
    expect(payload.messages.length).toBeGreaterThanOrEqual(1);
  });
});
