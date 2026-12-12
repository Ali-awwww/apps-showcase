// SPEC-WRITEAPI-1.0.0 §13 — send / edit / delete messages via the
// ChatAPI (TDD RED first). Fake-based, following the existing suites:
// makeFakeDb + makeFakeKv + real signWebhookPayload for signatures.
// NOTE on time: every call in one test advances nowMs by >=2 s, because
// the write path rate-limits (2 s interval per token+room) BEFORE body
// validation — a second call at the same nowMs answers 429 even when
// its body is invalid. That mirrors the read path (rate limit precedes
// the room fetch).
import { FirestoreRestError } from '../functions/api/_lib/firestore-rest';
import { handleInboxReceive } from '../functions/api/_lib/inbox';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import {
  handleDeleteMessage,
  handleEditMessage,
  handleSendMessage,
} from '../functions/api/_lib/room-messages';
import { signWebhookPayload } from '../functions/api/_lib/webhook-deliver';
import { handleNotify } from '../functions/api/notify';
import {
  TEST_ENV,
  guardDepsFor,
  makeFakeFetch,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);

const TOK1 = 'chat_tok-uid1';
const TOK2 = 'chat_tok-uid2';
const TOK3 = 'chat_tok-uid3';
const TOK4 = 'chat_tok-uid4';
const TOK9 = 'chat_tok-uid9';

async function seedToken(
  db: FakeDb,
  tokenText: string,
  uid: string,
  rooms: string[],
  extra: Record<string, unknown> = {}
) {
  const hash = await sha256Hex(tokenText);
  db.docs.set(`botTokens/${hash}`, {
    uid,
    tokenId: `tok-${uid}`,
    rooms,
    revoked: false,
    lastUsedAt: null,
    ...extra,
  });
  return hash;
}

async function seedWorld(opts: {
  suspendedUid2?: boolean;
  writeApiEnabled?: boolean | 'omit';
  webhooksEnabled?: boolean;
} = {}) {
  const db = newFakeDb();
  const flags: Record<string, unknown> = {
    readApiEnabled: true,
    webhooksEnabled: opts.webhooksEnabled ?? true,
  };
  if (opts.writeApiEnabled === 'omit') {
    // Flag missing entirely — fail closed, same as false.
  } else {
    flags.writeApiEnabled = opts.writeApiEnabled ?? true;
  }
  db.docs.set('platformConfig/chatapi', flags);
  db.docs.set('rooms/room1', {
    name: 'غرفة الاختبار',
    code: 'CODE1',
    creatorUid: 'uid1',
    createdAt: T0,
  });
  db.docs.set('rooms/room2', {
    name: 'غرفة ثانية',
    code: 'CODE2',
    creatorUid: 'uid1',
    createdAt: T0,
  });
  db.docs.set('rooms/room3', {
    name: 'غرفة بلا عضوية',
    code: 'CODE3',
    creatorUid: 'uid9',
    createdAt: T0,
  });
  // Members of room1: creator (uid1), plain member (uid2, real
  // member-doc avatar fields avatarType/avatarIcon), legacy userId-less
  // doc (uid3 via pointer), image-avatar member (uid4).
  db.docs.set('rooms/room1/members/mem1', {
    name: 'معاذ',
    status: 'approved',
    userId: 'uid1',
    roomCode: 'CODE1',
    isCreator: true,
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('rooms/room1/members/mem2', {
    name: 'فريم',
    status: 'approved',
    userId: 'uid2',
    roomCode: 'CODE1',
    isCreator: false,
    avatarType: 'icon',
    avatarIcon: 'star',
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('rooms/room1/members/mem3', {
    name: 'علي',
    status: 'approved',
    roomCode: 'CODE1',
    isCreator: false,
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('rooms/room1/members/mem4', {
    name: 'خالد بن أحمد',
    status: 'approved',
    userId: 'uid4',
    roomCode: 'CODE1',
    isCreator: false,
    avatarType: 'image',
    avatarIcon: 'shield',
    avatarUrl: 'https://example.com/a.png',
    createdAt: T0,
    updatedAt: T0,
  });
  // uid2 is also an approved member of room2 (FIX1 scope-only test:
  // token TOK2 is scoped to room1 only, so scope — not membership —
  // is the wall for a room2 send).
  db.docs.set('rooms/room2/members/mem2b', {
    name: 'فريم',
    status: 'approved',
    userId: 'uid2',
    roomCode: 'CODE2',
    isCreator: false,
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('rooms/room2/members/mem1b', {
    name: 'معاذ',
    status: 'approved',
    userId: 'uid1',
    roomCode: 'CODE2',
    isCreator: true,
    createdAt: T0,
    updatedAt: T0,
  });
  // Member pointers (users/{uid}/rooms/{roomId}).
  db.docs.set('users/uid1/rooms/room1', {
    roomId: 'room1',
    memberId: 'mem1',
    memberName: 'معاذ',
    roomCode: 'CODE1',
    updatedAt: T0,
  });
  db.docs.set('users/uid2/rooms/room1', {
    roomId: 'room1',
    memberId: 'mem2',
    memberName: 'فريم',
    roomCode: 'CODE1',
    updatedAt: T0,
  });
  db.docs.set('users/uid2/rooms/room2', {
    roomId: 'room2',
    memberId: 'mem2b',
    memberName: 'فريم',
    roomCode: 'CODE2',
    updatedAt: T0,
  });
  db.docs.set('users/uid3/rooms/room1', {
    roomId: 'room1',
    memberId: 'mem3',
    memberName: 'علي',
    roomCode: 'CODE1',
    updatedAt: T0,
  });
  db.docs.set('users/uid1/rooms/room2', {
    roomId: 'room2',
    memberId: 'mem1b',
    memberName: 'معاذ',
    roomCode: 'CODE2',
    updatedAt: T0,
  });
  // Profiles (username + status).
  db.docs.set('users/uid1', { username: 'muadh', status: 'active' });
  db.docs.set('users/uid2', {
    username: 'frame',
    status: opts.suspendedUid2 ? 'suspended' : 'active',
  });
  db.docs.set('users/uid3', { username: 'ali', status: 'active' });
  db.docs.set('users/uid4', { username: 'khalid', status: 'active' });
  db.docs.set('users/uid9', { username: 'stranger', status: 'active' });
  // Public username claims.
  for (const [name, uid] of [
    ['muadh', 'uid1'],
    ['frame', 'uid2'],
    ['ali', 'uid3'],
    ['khalid', 'uid4'],
    ['stranger', 'uid9'],
  ] as const) {
    db.docs.set(`usernames/${await sha256Hex(name)}`, { uid });
  }
  // Bot tokens.
  await seedToken(db, TOK1, 'uid1', ['room1', 'room2']);
  await seedToken(db, TOK2, 'uid2', ['room1']);
  await seedToken(db, TOK3, 'uid3', ['room1']);
  await seedToken(db, TOK4, 'uid4', ['room1']);
  await seedToken(db, TOK9, 'uid9', ['room1', 'room3']);
  // Seeded messages in room1 (all by uid2) + one in room2.
  db.docs.set('rooms/room1/messages/msg1', {
    senderName: 'فريم',
    memberId: 'mem2',
    senderUid: 'uid2',
    text: 'نص أصلي',
    mentions: ['uid1'],
    roomCode: 'CODE1',
    ts: T0,
  });
  db.docs.set('rooms/room1/messages/msg2', {
    senderName: 'فريم',
    memberId: 'mem2',
    senderUid: 'uid2',
    text: 'رسالة ثانية',
    roomCode: 'CODE1',
    ts: T0,
  });
  db.docs.set('rooms/room1/messages/msg3', {
    senderName: 'فريم',
    memberId: 'mem2',
    senderUid: 'uid2',
    text: 'رسالة ثالثة',
    roomCode: 'CODE1',
    ts: T0,
  });
  db.docs.set('rooms/room2/messages/msgOther', {
    senderName: 'معاذ',
    memberId: 'mem1b',
    senderUid: 'uid1',
    text: 'من غرفة أخرى',
    roomCode: 'CODE2',
    ts: T0,
  });
  const fake = makeFakeKv();
  return { db, ...fake };
}

type World = Awaited<ReturnType<typeof seedWorld>>;

function makeDeliver(records: Array<{ url: string; init: any }>) {
  return (async (url: string, init?: any) => {
    records.push({ url, init });
    return { status: 200 };
  }) as unknown as typeof fetch;
}

function depsFor(world: World, nowMs: number, extra: Record<string, unknown> = {}) {
  const delivered: Array<{ url: string; init: any }> = [];
  return {
    ...guardDepsFor(world.db, world.kv, nowMs),
    deliverFetch: makeDeliver(delivered),
    sleep: async () => {},
    ...extra,
    _delivered: delivered,
  } as any;
}

async function send(
  world: World,
  body: Record<string, unknown>,
  auth: string | null,
  nowMs: number,
  extra: Record<string, unknown> = {}
) {
  return handleSendMessage(TEST_ENV, body, auth, depsFor(world, nowMs, extra));
}

describe('WRITEAPI case 1 — send happy path', () => {
  test('1. 201 + doc shape field-for-field identical to a client-written doc', async () => {
    const world = await seedWorld();
    const res = await send(
      world,
      { roomId: 'room1', text: 'مرحباً بالفريق' },
      `Bearer ${TOK1}`,
      NOW
    );
    expect(res.status).toBe(201);
    const payload = res.payload as any;
    expect(payload.ok).toBe(true);
    expect(payload.roomId).toBe('room1');
    expect(payload.roomName).toBe('غرفة الاختبار');
    const msg = payload.message;
    expect(msg.senderName).toBe('معاذ');
    expect(msg.text).toBe('مرحباً بالفريق');
    expect(msg.viaApi).toBe(true);
    expect(msg.ts).toBe(new Date(NOW).toISOString());
    expect(msg.mentions).toEqual([]);
    expect(msg.id).toMatch(/^[A-Za-z0-9]{20}$/);
    const stored = world.db.docs.get(`rooms/room1/messages/${msg.id}`);
    expect(stored).not.toBe(undefined);
    expect(Object.keys(stored!).sort()).toEqual(
      ['memberId', 'roomCode', 'senderName', 'senderUid', 'text', 'ts', 'viaApi'].sort()
    );
    expect(stored!.senderUid).toBe('uid1');
    expect(stored!.senderName).toBe('معاذ');
    expect(stored!.memberId).toBe('mem1');
    expect(stored!.roomCode).toBe('CODE1');
    expect(stored!.ts).toEqual(new Date(NOW));
    expect((stored as any).senderRank).toBe(undefined);
    expect((stored as any).edited).toBe(undefined);
    // Post-write pointer + dedupe key (read-API fast path).
    const pointer = JSON.parse(world.store.get('room-latest:room1') ?? 'null');
    expect(pointer).toEqual({ messageId: msg.id, ts: NOW });
    expect(world.store.get(`notify:${msg.id}`)).toBe('1');
  });

  test('1b. send via Firebase ID token works, sender = token owner', async () => {
    const world = await seedWorld();
    const res = await send(
      world,
      { roomId: 'room1', text: 'من الجلسة' },
      'Bearer id-uid1',
      NOW
    );
    expect(res.status).toBe(201);
    const msg = (res.payload as any).message;
    const stored = world.db.docs.get(`rooms/room1/messages/${msg.id}`);
    expect(stored!.senderUid).toBe('uid1');
    expect(stored!.senderName).toBe('معاذ');
  });
});

describe('WRITEAPI cases 2–4 — auth / scope', () => {
  test('2. non-member -> 403, nothing written', async () => {
    const world = await seedWorld();
    const res = await send(
      world,
      { roomId: 'room1', text: 'دخيل' },
      `Bearer ${TOK9}`,
      NOW
    );
    expect(res.status).toBe(403);
    expect((res.payload as any).error).toBe('لست عضواً معتمداً في هذه الغرفة.');
    expect(world.db.creates).toEqual([]);
  });

  test('3. room outside token scope -> 403, nothing written', async () => {
    const world = await seedWorld();
    const res = await send(
      world,
      { roomId: 'room2', text: 'خارج النطاق' },
      `Bearer ${TOK2}`,
      NOW
    );
    expect(res.status).toBe(403);
    expect((res.payload as any).error).toBe('هذه الغرفة خارج نطاق الرمز.');
    expect(world.db.creates).toEqual([]);
  });

  test('3b. scope-only: approved member of room2, token scoped to room1 -> 403 scope error', async () => {
    // uid2 IS an approved member of room2 (mem2b) — the only wall here
    // is the token scope, not membership.
    const world = await seedWorld();
    const res = await send(
      world,
      { roomId: 'room2', text: 'عضو لكن خارج النطاق' },
      `Bearer ${TOK2}`,
      NOW
    );
    expect(res.status).toBe(403);
    expect((res.payload as any).error).toBe('هذه الغرفة خارج نطاق الرمز.');
    expect(world.db.creates).toEqual([]);
  });

  test('4. revoked / unknown / query-param token -> 401', async () => {
    const world = await seedWorld();
    await seedToken(world.db, 'chat_revoked', 'uid1', ['room1'], { revoked: true });
    const revoked = await send(
      world,
      { roomId: 'room1', text: 'x' },
      'Bearer chat_revoked',
      NOW
    );
    expect(revoked.status).toBe(401);
    expect((revoked.payload as any).error).toBe('يلزم رمز صالح للكتابة.');
    const unknown = await send(
      world,
      { roomId: 'room1', text: 'x' },
      'Bearer chat_nope',
      NOW + 3000
    );
    expect(unknown.status).toBe(401);
    // A token carried only in ?token= never reaches the handler — the
    // route never reads query params, so the call arrives with no
    // Authorization header and answers 401.
    const queryOnly = await send(world, { roomId: 'room1', text: 'x' }, null, NOW + 6000);
    expect(queryOnly.status).toBe(401);
    expect(world.db.creates).toEqual([]);
  });
});

describe('WRITEAPI cases 5–7 — validation', () => {
  test('5. empty -> 400; 2001 chars -> 400; exactly 2000 -> 201', async () => {
    const world = await seedWorld();
    const empty = await send(world, { roomId: 'room1', text: '   ' }, `Bearer ${TOK1}`, NOW);
    expect(empty.status).toBe(400);
    expect((empty.payload as any).error).toBe('نص الرسالة غير صالح.');
    const long = await send(
      world,
      { roomId: 'room1', text: 'x'.repeat(2001) },
      `Bearer ${TOK1}`,
      NOW + 3000
    );
    expect(long.status).toBe(400);
    expect((long.payload as any).error).toBe('الرسالة يجب ألا تتجاوز 2000 حرفاً.');
    const exact = await send(
      world,
      { roomId: 'room1', text: 'x'.repeat(2000) },
      `Bearer ${TOK1}`,
      NOW + 6000
    );
    expect(exact.status).toBe(201);
    expect(world.db.creates.length).toBe(1);
  });

  // SPEC-D1 S10 (D-S10-3): the write API accepts media now — the
  // client sends images/videos (Supabase URLs) through sendRoomMessage
  // and the migration must not break a working feature. Valid media
  // stores; anything else is 400 and nothing is written.
  test('6. valid media -> 201 with media; bad media -> 400, nothing written', async () => {
    const world = await seedWorld();
    const res = await send(
      world,
      {
        roomId: 'room1',
        text: 'صورة',
        mediaType: 'image',
        mediaUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-a.png',
      },
      `Bearer ${TOK1}`,
      NOW
    );
    expect(res.status).toBe(201);
    expect((res.payload as any).message.media).toEqual({
      mediaType: 'image',
      mediaUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-a.png',
    });
    expect(world.db.creates.length).toBe(1);
    const badUrl = await send(
      world,
      {
        roomId: 'room1',
        text: 'صورة',
        mediaType: 'image',
        mediaUrl: 'http://example.com/a.png',
      },
      `Bearer ${TOK1}`,
      NOW + 3000
    );
    expect(badUrl.status).toBe(400);
    // Voice messages: 'audio' is a valid mediaType now, so the bad-type
    // example is a type that stays unsupported.
    const badType = await send(
      world,
      {
        roomId: 'room1',
        text: 'صورة',
        mediaType: 'file',
        mediaUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-a.mp3',
      },
      `Bearer ${TOK1}`,
      NOW + 6000
    );
    expect(badType.status).toBe(400);
    expect(world.db.creates.length).toBe(1);
  });

  test('7. unknown reply -> 400; reply from another room -> 400', async () => {
    const world = await seedWorld();
    const unknown = await send(
      world,
      { roomId: 'room1', text: 'رد', replyToMessageId: 'msgNope' },
      `Bearer ${TOK1}`,
      NOW
    );
    expect(unknown.status).toBe(400);
    expect((unknown.payload as any).error).toBe('الرسالة المقتبسة غير موجودة.');
    const foreign = await send(
      world,
      { roomId: 'room1', text: 'رد', replyToMessageId: 'msgOther' },
      `Bearer ${TOK1}`,
      NOW + 3000
    );
    expect(foreign.status).toBe(400);
    expect((foreign.payload as any).error).toBe('الرسالة المقتبسة غير موجودة.');
    const ok = await send(
      world,
      { roomId: 'room1', text: 'رد صحيح', replyToMessageId: 'msg1' },
      `Bearer ${TOK1}`,
      NOW + 6000
    );
    expect(ok.status).toBe(201);
    const stored = world.db.docs.get(
      `rooms/room1/messages/${(ok.payload as any).message.id}`
    );
    expect(stored!.replyToMessageId).toBe('msg1');
  });
});

describe('WRITEAPI cases 8–10 — identity / membership edges', () => {
  test('8. body senderName/senderUid/memberId/ts/roomCode ignored; avatar copied from member doc', async () => {
    const world = await seedWorld();
    const res = await send(
      world,
      {
        roomId: 'room1',
        text: 'هوية',
        senderName: 'مزيف',
        senderUid: 'uid9',
        memberId: 'memX',
        ts: '2000-01-01T00:00:00.000Z',
        roomCode: 'FAKE',
      },
      `Bearer ${TOK1}`,
      NOW
    );
    expect(res.status).toBe(201);
    const stored = world.db.docs.get(
      `rooms/room1/messages/${(res.payload as any).message.id}`
    );
    expect(stored!.senderName).toBe('معاذ');
    expect(stored!.senderUid).toBe('uid1');
    expect(stored!.memberId).toBe('mem1');
    expect(stored!.roomCode).toBe('CODE1');
    expect(stored!.ts).toEqual(new Date(NOW));
    // Avatar comes from the member doc (mem2, real member-doc shape:
    // avatarType/avatarIcon/avatarUrl), never from the body.
    const res2 = await send(
      world,
      { roomId: 'room1', text: 'أفاتار', senderAvatarIcon: 'hacked' },
      `Bearer ${TOK2}`,
      NOW + 3000
    );
    expect(res2.status).toBe(201);
    const stored2 = world.db.docs.get(
      `rooms/room1/messages/${(res2.payload as any).message.id}`
    );
    expect(stored2!.senderAvatarType).toBe('icon');
    expect(stored2!.senderAvatarIcon).toBe('star');
    expect(stored2!.senderAvatarUrl).toBe(undefined);
    // Image avatar: avatarUrl is copied too.
    const res3 = await send(
      world,
      { roomId: 'room1', text: 'صورة' },
      `Bearer ${TOK4}`,
      NOW + 6000
    );
    expect(res3.status).toBe(201);
    const stored3 = world.db.docs.get(
      `rooms/room1/messages/${(res3.payload as any).message.id}`
    );
    expect(stored3!.senderAvatarType).toBe('image');
    expect(stored3!.senderAvatarIcon).toBe('shield');
    expect(stored3!.senderAvatarUrl).toBe('https://example.com/a.png');
  });

  test('9. creator without a member doc -> 403, nothing written', async () => {
    const world = await seedWorld();
    const res = await send(
      world,
      { roomId: 'room3', text: 'بلا عضوية' },
      `Bearer ${TOK9}`,
      NOW
    );
    expect(res.status).toBe(403);
    expect((res.payload as any).error).toBe('أكمل عضويتك في التطبيق أولاً.');
    expect(world.db.creates).toEqual([]);
  });

  test('10. suspended account -> 403', async () => {
    const world = await seedWorld({ suspendedUid2: true });
    const res = await send(
      world,
      { roomId: 'room1', text: 'موقوف' },
      `Bearer ${TOK2}`,
      NOW
    );
    expect(res.status).toBe(403);
    expect((res.payload as any).error).toBe('الحساب موقوف حالياً.');
    expect(world.db.creates).toEqual([]);
  });
});

describe('FIX1 B2 — sender member doc must be linked to the caller', () => {
  test('B2a. pointer to a userId-less legacy doc -> 403, nothing written', async () => {
    // uid3 passes the READ-path membership tolerance (pointer leg of
    // checkMembershipWithLeg), but the rules' create invariant
    // (firestore.rules:813-815) requires the member doc's userId ==
    // request.auth.uid — so the send must fail here, under the
    // caller's own name, not the unclaimed doc's.
    const world = await seedWorld();
    const res = await send(
      world,
      { roomId: 'room1', text: 'باسم مستعار' },
      `Bearer ${TOK3}`,
      NOW
    );
    expect(res.status).toBe(403);
    expect((res.payload as any).error).toBe('أكمل عضويتك في التطبيق أولاً.');
    expect(world.db.creates).toEqual([]);
  });

  test('B2b. pointer to another uid’s member doc is ignored; own doc is used', async () => {
    const world = await seedWorld();
    // Point uid2's entry at uid1's member doc (mem1).
    world.db.docs.set('users/uid2/rooms/room1', {
      roomId: 'room1',
      memberId: 'mem1',
      memberName: 'معاذ',
      roomCode: 'CODE1',
      updatedAt: T0,
    });
    const res = await send(
      world,
      { roomId: 'room1', text: 'لي' },
      `Bearer ${TOK2}`,
      NOW
    );
    expect(res.status).toBe(201);
    const stored = world.db.docs.get(
      `rooms/room1/messages/${(res.payload as any).message.id}`
    );
    expect(stored!.memberId).toBe('mem2');
    expect(stored!.senderName).toBe('فريم');
  });
});

describe('WRITEAPI case 11 — mentions', () => {
  test('11. explicit list validated; @-tokens resolved like the client', async () => {
    const world = await seedWorld();
    let t = NOW;
    const next = () => (t += 3000);
    const badMember = await send(
      world,
      { roomId: 'room1', text: 'x', mentions: ['uid9'] },
      `Bearer ${TOK1}`,
      next()
    );
    expect(badMember.status).toBe(400);
    expect((badMember.payload as any).error).toBe('قائمة الذكر غير صالحة.');
    const badSelf = await send(
      world,
      { roomId: 'room1', text: 'x', mentions: ['uid1'] },
      `Bearer ${TOK1}`,
      next()
    );
    expect(badSelf.status).toBe(400);
    const tooMany = await send(
      world,
      { roomId: 'room1', text: 'x', mentions: Array.from({ length: 11 }, (_, i) => `u${i}`) },
      `Bearer ${TOK1}`,
      next()
    );
    expect(tooMany.status).toBe(400);
    const explicit = await send(
      world,
      { roomId: 'room1', text: 'صريح', mentions: ['uid2', 'uid2'] },
      `Bearer ${TOK1}`,
      next()
    );
    expect(explicit.status).toBe(201);
    expect((explicit.payload as any).message.mentions).toEqual(['uid2']);
    // @username via the public claim.
    const byUsername = await send(
      world,
      { roomId: 'room1', text: 'مرحبا @frame كيف حالك' },
      `Bearer ${TOK1}`,
      next()
    );
    expect(byUsername.status).toBe(201);
    expect((byUsername.payload as any).message.mentions).toEqual(['uid2']);
    // Display-name fallback.
    const byDisplay = await send(
      world,
      { roomId: 'room1', text: 'مرحبا @فريم' },
      `Bearer ${TOK1}`,
      next()
    );
    expect((byDisplay.payload as any).message.mentions).toEqual(['uid2']);
    // First-word fallback for a multi-word display name.
    const byFirstWord = await send(
      world,
      { roomId: 'room1', text: 'مرحبا @خالد' },
      `Bearer ${TOK1}`,
      next()
    );
    expect((byFirstWord.payload as any).message.mentions).toEqual(['uid4']);
    // Unknown @ stays plain text — no mentions stored.
    const unknown = await send(
      world,
      { roomId: 'room1', text: 'مرحبا @ghostuser' },
      `Bearer ${TOK1}`,
      next()
    );
    expect((unknown.payload as any).message.mentions).toEqual([]);
    // Username claim of a non-member is not resolved.
    const nonMember = await send(
      world,
      { roomId: 'room1', text: 'مرحبا @stranger' },
      `Bearer ${TOK1}`,
      next()
    );
    expect((nonMember.payload as any).message.mentions).toEqual([]);
    // The sender is never mentioned, even by @-ing their own name.
    const self = await send(
      world,
      { roomId: 'room1', text: 'مرحبا @معاذ' },
      `Bearer ${TOK1}`,
      next()
    );
    expect((self.payload as any).message.mentions).toEqual([]);
    // Legacy member without userId cannot be @-resolved (client parity:
    // resolveRoomMentions needs a userId on the member doc).
    const legacy = await send(
      world,
      { roomId: 'room1', text: 'مرحبا @ali' },
      `Bearer ${TOK1}`,
      next()
    );
    expect((legacy.payload as any).message.mentions).toEqual([]);
  });
});

describe('WRITEAPI case 12 — edit', () => {
  test('12. owner edit changes only text/mentions/edited; non-owner 403; missing 404', async () => {
    const world = await seedWorld();
    const before = { ...world.db.docs.get('rooms/room1/messages/msg1')! };
    const res = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1', text: 'نص معدل' },
      `Bearer ${TOK2}`,
      depsFor(world, NOW)
    );
    expect(res.status).toBe(200);
    const after = world.db.docs.get('rooms/room1/messages/msg1')!;
    expect(after.text).toBe('نص معدل');
    expect(after.edited).toBe(true);
    // Re-resolution from the new text (no @) cleared the old mention.
    expect(after.mentions).toEqual([]);
    for (const k of ['senderName', 'memberId', 'senderUid', 'roomCode', 'ts']) {
      expect(after[k]).toEqual(before[k]);
    }
    // The only key added is `edited` itself.
    expect(Object.keys(after).sort()).toEqual([...Object.keys(before), 'edited'].sort());
    expect((res.payload as any).message.edited).toBe(true);
    expect((res.payload as any).message.viaApi).toBe(undefined);
    // Explicit mentions win on edit.
    const explicit = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1', text: 'نص معدل 2', mentions: ['uid1'] },
      `Bearer ${TOK2}`,
      depsFor(world, NOW + 3000)
    );
    expect(explicit.status).toBe(200);
    expect(world.db.docs.get('rooms/room1/messages/msg1')!.mentions).toEqual(['uid1']);
    // Non-owner -> 403, doc unchanged.
    const snapshot = { ...world.db.docs.get('rooms/room1/messages/msg1')! };
    const forbidden = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1', text: 'تخريب' },
      `Bearer ${TOK1}`,
      depsFor(world, NOW + 6000)
    );
    expect(forbidden.status).toBe(403);
    expect((forbidden.payload as any).error).toBe('لا يمكنك تعديل رسالة غيرك.');
    expect(world.db.docs.get('rooms/room1/messages/msg1')).toEqual(snapshot);
    // Missing message -> 404.
    const missing = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msgNope', text: 'x' },
      `Bearer ${TOK2}`,
      depsFor(world, NOW + 9000)
    );
    expect(missing.status).toBe(404);
    expect((missing.payload as any).error).toBe('الرسالة غير موجودة.');
    // Empty / too-long text -> 400.
    const empty = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1', text: '  ' },
      `Bearer ${TOK2}`,
      depsFor(world, NOW + 12000)
    );
    expect(empty.status).toBe(400);
    const long = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1', text: 'x'.repeat(2001) },
      `Bearer ${TOK2}`,
      depsFor(world, NOW + 15000)
    );
    expect(long.status).toBe(400);
    // M1: editing a doc that never had `mentions` must not add the key.
    const before2 = { ...world.db.docs.get('rooms/room1/messages/msg2')! };
    expect('mentions' in before2).toBe(false);
    const noKey = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg2', text: 'رسالة ثانية معدلة' },
      `Bearer ${TOK2}`,
      depsFor(world, NOW + 18000)
    );
    expect(noKey.status).toBe(200);
    const after2 = world.db.docs.get('rooms/room1/messages/msg2')!;
    expect('mentions' in after2).toBe(false);
    expect(Object.keys(after2).sort()).toEqual(
      [...Object.keys(before2), 'edited'].sort()
    );
    // Explicit `mentions: []` still clears a stored list.
    const cleared = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1', text: 'نص معدل 3', mentions: [] },
      `Bearer ${TOK2}`,
      depsFor(world, NOW + 21000)
    );
    expect(cleared.status).toBe(200);
    expect(world.db.docs.get('rooms/room1/messages/msg1')!.mentions).toEqual([]);
  });
});

describe('WRITEAPI case 13 — delete', () => {
  test('13. owner deletes; creator deletes another’s; non-creator non-owner 403; missing 404', async () => {
    const world = await seedWorld();
    const owner = await handleDeleteMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1' },
      `Bearer ${TOK2}`,
      depsFor(world, NOW)
    );
    expect(owner.status).toBe(200);
    expect((owner.payload as any)).toEqual({
      ok: true,
      roomId: 'room1',
      messageId: 'msg1',
      deleted: true,
    });
    expect(world.db.docs.get('rooms/room1/messages/msg1')).toBe(undefined);
    const creator = await handleDeleteMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg2' },
      `Bearer ${TOK1}`,
      depsFor(world, NOW + 3000)
    );
    expect(creator.status).toBe(200);
    expect(world.db.docs.get('rooms/room1/messages/msg2')).toBe(undefined);
    const forbidden = await handleDeleteMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg3' },
      `Bearer ${TOK3}`,
      depsFor(world, NOW + 6000)
    );
    expect(forbidden.status).toBe(403);
    expect((forbidden.payload as any).error).toBe('لا يمكنك حذف هذه الرسالة.');
    expect(world.db.docs.get('rooms/room1/messages/msg3')).not.toBe(undefined);
    const missing = await handleDeleteMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msgNope' },
      `Bearer ${TOK2}`,
      depsFor(world, NOW + 9000)
    );
    expect(missing.status).toBe(404);
    expect((missing.payload as any).error).toBe('الرسالة غير موجودة.');
  });
});

describe('WRITEAPI cases 14–15 — fan-out', () => {
  const INBOX_ID = 'inbox_AAAAAAAAAAAAAAAA';
  async function seedWebhookWorld() {
    const world = await seedWorld();
    world.db.docs.set('users/uid1/webhooks/wh1', {
      url: `https://apps-showcase.pages.dev/api/inbox/${INBOX_ID}`,
      rooms: ['room1'],
      enabled: true,
      status: 'active',
      consecutiveFailures: 0,
    });
    world.db.docs.set('webhookSecrets/wh1', { secret: 's-wh1' });
    const readKeyHash = await sha256Hex('ibk_test-read-key');
    await world.kv.put(
      `inbox:${INBOX_ID}`,
      JSON.stringify({
        agentUid: 'uid1',
        readKeyHash,
        createdAt: new Date(NOW).toISOString(),
      })
    );
    return world;
  }

  test('14. send fans out with viaApi:true incl. sender’s own webhook; inbox stores it; edit/delete fan out nothing', async () => {
    const world = await seedWebhookWorld();
    const delivered: Array<{ url: string; init: any }> = [];
    const deps = {
      ...depsFor(world, NOW),
      deliverFetch: makeDeliver(delivered),
    };
    const res = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', text: 'مرحبا @frame' },
      `Bearer ${TOK1}`,
      deps
    );
    expect(res.status).toBe(201);
    const webhooks = (res.payload as any).webhooks;
    expect(webhooks.attempted).toBe(1);
    expect(webhooks.delivered).toBe(1);
    expect(webhooks.failed).toBe(0);
    expect(typeof (res.payload as any).push.sent).toBe('number');
    expect(typeof (res.payload as any).push.failed).toBe('number');
    expect(typeof (res.payload as any).push.skipped).toBe('object');
    expect(delivered.length).toBe(1);
    const body = delivered[0].init.body as string;
    const payload = JSON.parse(body);
    expect(payload.viaApi).toBe(true);
    expect(payload.event).toBe('message.created');
    expect(payload.message.mentions).toEqual(['uid2']);
    expect(payload.message.senderName).toBe('معاذ');
    // The delivered event stores in the inbox (real signature).
    const sig = await signWebhookPayload('s-wh1', body);
    const received = await handleInboxReceive(
      TEST_ENV,
      INBOX_ID,
      body,
      sig,
      'message.created',
      guardDepsFor(world.db, world.kv, NOW)
    );
    expect(received.status).toBe(200);
    expect((received.payload as any).stored).toBe(true);
    // Edit / delete trigger NO fan-out.
    const calls: Array<{ url: string; init: any }> = [];
    const editDeps = { ...depsFor(world, NOW + 3000), deliverFetch: makeDeliver(calls) };
    const edit = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1', text: 'معدل' },
      `Bearer ${TOK2}`,
      editDeps
    );
    expect(edit.status).toBe(200);
    const delDeps = { ...depsFor(world, NOW + 6000), deliverFetch: makeDeliver(calls) };
    const del = await handleDeleteMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg2' },
      `Bearer ${TOK2}`,
      delDeps
    );
    expect(del.status).toBe(200);
    expect(calls).toEqual([]);
    expect((edit.payload as any).webhooks).toBe(undefined);
    expect((del.payload as any).webhooks).toBe(undefined);
  });

  test('15. fan-out failure never fails the send: still 201, webhooks.status error, message stored', async () => {
    const world = await seedWebhookWorld();
    // The members list (used only by fan-out here) fails; every other
    // Firestore call delegates to the real fake.
    const baseFetch = makeFakeFetch(world.db);
    const failingFetch = (async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? 'GET').toUpperCase() === 'GET' &&
        url.includes('/rooms/room1/members?pageSize=')
      ) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ error: { status: 'INTERNAL', message: 'boom' } }),
        };
      }
      return baseFetch(url, init);
    }) as unknown as typeof fetch;
    const res = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', text: 'رغم العطل' },
      `Bearer ${TOK1}`,
      { ...depsFor(world, NOW), fetchImpl: failingFetch }
    );
    expect(res.status).toBe(201);
    expect((res.payload as any).webhooks).toEqual({ status: 'error' });
    expect(world.db.creates.length).toBe(1);
  });
});

describe('WRITEAPI cases 16–17 — rate limits', () => {
  test('16. second send <2 s -> 429 + Retry-After; different room unaffected', async () => {
    const world = await seedWorld();
    const first = await send(world, { roomId: 'room1', text: 'أولى' }, `Bearer ${TOK1}`, NOW);
    expect(first.status).toBe(201);
    const fast = await send(world, { roomId: 'room1', text: 'سريعة' }, `Bearer ${TOK1}`, NOW + 1000);
    expect(fast.status).toBe(429);
    expect((fast.payload as any).error).toBe(
      'إرسال سريع جداً — انتظر قليلاً ثم أعد المحاولة.'
    );
    expect(fast.retryAfterSeconds).toBe(1);
    const otherRoom = await send(
      world,
      { roomId: 'room2', text: 'غرفة أخرى' },
      `Bearer ${TOK1}`,
      NOW + 1000
    );
    expect(otherRoom.status).toBe(201);
  });

  test('16b. daily cap does not mask a missing room: capped token + unknown room -> 404', async () => {
    const world = await seedWorld();
    const tokenHash = await sha256Hex(TOK1);
    world.store.set(`writes:${tokenHash}:2026-05-28`, '1000');
    const res = await send(
      world,
      { roomId: 'roomNope', text: 'x' },
      `Bearer ${TOK1}`,
      NOW
    );
    expect(res.status).toBe(404);
    expect((res.payload as any).error).toBe('الغرفة غير موجودة.');
  });

  test('17. daily cap: 1000th bot-token send succeeds, 1001st -> 429; edits/deletes do not consume it', async () => {
    const world = await seedWorld();
    const ids: string[] = [];
    // Bot-token daily cap is 1000 (raised from 100, Ali 2026-12-12).
    // Seed the counter at 998 so the boundary is exercised without
    // 1000 sends; 3 s pacing keeps the 20/minute burst limit out.
    const seedHash = await sha256Hex(TOK1);
    world.store.set(`writes:${seedHash}:2026-05-28`, '998');
    for (let i = 0; i < 2; i++) {
      const res = await send(
        world,
        { roomId: 'room1', text: `رسالة ${i}` },
        `Bearer ${TOK1}`,
        NOW + i * 3000
      );
      expect(res.status).toBe(201);
      ids.push((res.payload as any).message.id);
    }
    const over = await send(
      world,
      { roomId: 'room1', text: 'الزائدة' },
      `Bearer ${TOK1}`,
      NOW + 2 * 3000
    );
    expect(over.status).toBe(429);
    expect((over.payload as any).error).toBe(
      'وصلت إلى الحد اليومي للإرسال (1000 رسالة). حاول غداً.'
    );
    expect(over.retryAfterSeconds).toBeGreaterThan(0);
    expect(over.retryAfterSeconds).toBeLessThanOrEqual(86400);
    const tokenHash = await sha256Hex(TOK1);
    expect(world.store.get(`writes:${tokenHash}:2026-05-28`)).toBe('1000');
    // Edits and deletes still work at the cap and do not consume it.
    const edit = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: ids[1], text: 'تصحيح' },
      `Bearer ${TOK1}`,
      depsFor(world, NOW + 2 * 3000 + 3000)
    );
    expect(edit.status).toBe(200);
    const del = await handleDeleteMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: ids[0] },
      `Bearer ${TOK1}`,
      depsFor(world, NOW + 2 * 3000 + 6000)
    );
    expect(del.status).toBe(200);
    expect(world.store.get(`writes:${tokenHash}:2026-05-28`)).toBe('1000');
  });
});

describe('WRITEAPI cases 18–20 — flag / backend / lastUsedAt', () => {
  test('18. flag off or missing -> 503 on POST/PATCH/DELETE, nothing written', async () => {
    for (const flag of [false, 'omit'] as const) {
      const world = await seedWorld({ writeApiEnabled: flag });
      const post = await send(world, { roomId: 'room1', text: 'x' }, `Bearer ${TOK1}`, NOW);
      expect(post.status).toBe(503);
      expect((post.payload as any).error).toBe('واجهة الكتابة متوقفة حالياً.');
      const patch = await handleEditMessage(
        TEST_ENV,
        { roomId: 'room1', messageId: 'msg1', text: 'x' },
        `Bearer ${TOK2}`,
        depsFor(world, NOW)
      );
      expect(patch.status).toBe(503);
      const del = await handleDeleteMessage(
        TEST_ENV,
        { roomId: 'room1', messageId: 'msg1' },
        `Bearer ${TOK2}`,
        depsFor(world, NOW)
      );
      expect(del.status).toBe(503);
      expect(world.db.creates).toEqual([]);
      expect(world.db.patches).toEqual([]);
      expect(world.db.deletes).toEqual([]);
    }
  });

  test('19. Firestore create throwing -> 500, nothing written; create returning non-200 -> 503', async () => {
    const world = await seedWorld();
    const baseFetch = makeFakeFetch(world.db);
    const throwingFetch = (async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? 'GET').toUpperCase() === 'POST' &&
        url.includes('/messages?documentId=')
      ) {
        throw new FirestoreRestError(500, 'INTERNAL');
      }
      return baseFetch(url, init);
    }) as unknown as typeof fetch;
    const res = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', text: 'x' },
      `Bearer ${TOK1}`,
      { ...depsFor(world, NOW), fetchImpl: throwingFetch }
    );
    expect(res.status).toBe(500);
    expect((res.payload as any).error).toBe('تعذر إرسال الرسالة حالياً.');
    expect(world.db.creates).toEqual([]);
    // A non-200 create (e.g. an id collision) answers 503; the caller
    // retries with a fresh id (SPEC §6.4).
    const world2 = await seedWorld();
    const baseFetch2 = makeFakeFetch(world2.db);
    const conflictFetch = (async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? 'GET').toUpperCase() === 'POST' &&
        url.includes('/messages?documentId=')
      ) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: { status: 'ALREADY_EXISTS' } }),
        };
      }
      return baseFetch2(url, init);
    }) as unknown as typeof fetch;
    const res2 = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', text: 'x' },
      `Bearer ${TOK1}`,
      { ...depsFor(world2, NOW), fetchImpl: conflictFetch }
    );
    expect(res2.status).toBe(503);
  });

  test('20. lastUsedAt touched at most once an hour on write', async () => {
    const world = await seedWorld();
    const hash = await sha256Hex(TOK1);
    const tokenPatches = () =>
      world.db.patches.filter((p) => p.path === `botTokens/${hash}`);
    const first = await send(world, { roomId: 'room1', text: 'أولى' }, `Bearer ${TOK1}`, NOW);
    expect(first.status).toBe(201);
    expect(tokenPatches().length).toBe(1);
    expect(tokenPatches()[0].data.lastUsedAt).toEqual(new Date(NOW));
    const second = await send(
      world,
      { roomId: 'room1', text: 'ثانية' },
      `Bearer ${TOK1}`,
      NOW + 30 * 60 * 1000
    );
    expect(second.status).toBe(201);
    expect(tokenPatches().length).toBe(1);
    const third = await send(
      world,
      { roomId: 'room1', text: 'ثالثة' },
      `Bearer ${TOK1}`,
      NOW + 61 * 60 * 1000
    );
    expect(third.status).toBe(201);
    expect(tokenPatches().length).toBe(2);
  });
});

describe('WRITEAPI cases 21–22 — notify regression / KV failure', () => {
  test('21. notify refactor regression: handleNotify behaviour unchanged', async () => {
    const world = await seedWorld();
    world.db.docs.set('users/uid1/webhooks/wh1', {
      url: 'https://example.com/hook',
      rooms: ['room1'],
      enabled: true,
      status: 'active',
      consecutiveFailures: 0,
    });
    world.db.docs.set('webhookSecrets/wh1', { secret: 's-wh1' });
    const delivered: Array<{ url: string; init: any }> = [];
    const deps = {
      ...depsFor(world, NOW),
      deliverFetch: makeDeliver(delivered),
    };
    const first = await handleNotify(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1' },
      'Bearer id-uid2',
      deps
    );
    expect(first.status).toBe(200);
    expect((first.payload as any).deduped).toBe(false);
    expect((first.payload as any).webhooks.attempted).toBe(1);
    expect((first.payload as any).webhooks.delivered).toBe(1);
    // SPEC-NOTIF-1.1.0 §9 F2 — the old fcm: not-built boundary is
    // replaced by the real push outcome (disabled here: the flag is off).
    expect((first.payload as any).push).toEqual({ status: 'disabled', attempted: 0, sent: 0, failed: 0, expired: 0, skipped: { 'push-disabled-flag': 1 }, failures: [] });
    expect((first.payload as any).fcm).toBeUndefined();
    expect(delivered.length).toBe(1);
    const pointer = JSON.parse(world.store.get('room-latest:room1') ?? 'null');
    expect(pointer).toEqual({ messageId: 'msg1', ts: NOW });
    // Second notify for the same message dedupes, no second delivery.
    const second = await handleNotify(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1' },
      'Bearer id-uid2',
      deps
    );
    expect(second.status).toBe(200);
    expect((second.payload as any).deduped).toBe(true);
    expect(delivered.length).toBe(1);
    // A non-author is still refused.
    const foreign = await handleNotify(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1' },
      'Bearer id-uid1',
      deps
    );
    expect(foreign.status).toBe(403);
  });

  // SPEC-ROOMMSGS-1.0.0 §3.1 — SUPERSEDES the old fail-closed pin:
  // a KV failure during the rate-limit step must NOT 429 the send.
  // The limiter fails open; the send proceeds and is stored.
  test('22. KV failure during the rate-limit step -> send proceeds (201), message stored', async () => {
    const world = await seedWorld();
    const brokenKv = {
      get: async () => {
        throw new Error('kv down');
      },
      put: async () => {},
      delete: async () => {},
      list: async () => ({ keys: [], list_complete: true }),
    };
    const res = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', text: 'x' },
      `Bearer ${TOK1}`,
      { ...guardDepsFor(world.db, brokenKv, NOW), deliverFetch: makeDeliver([]), sleep: async () => {} }
    );
    expect(res.status).toBe(201);
    expect((res.payload as any).ok).toBe(true);
    expect(world.db.creates.length).toBe(1);
  });
});
