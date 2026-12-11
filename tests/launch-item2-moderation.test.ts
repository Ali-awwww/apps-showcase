// SPEC-LAUNCH-ITEM2 — room moderation: report, ban/unban, per-minute
// send burst limit. TDD RED first: the handlers / store methods under
// test do not exist yet (submitRoomReport, listRoomReports,
// banRoomMember, unbanRoomMember, banMemberBundle, unbanMemberBundle,
// createReport, listReports, the burst check in beginWriteOp).
// Fake Firestore backend (same pattern as chatapi-writeapi.test.ts) +
// a sqlite D1 for the new store methods.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  fetchRoomMessagesPage,
  handleEditMessage,
  handleSendMessage,
} from '../functions/api/_lib/room-messages';
import {
  approveJoinRequest,
  banRoomMember,
  listRoomMembers,
  listRoomReports,
  submitJoinRequest,
  submitRoomReport,
  unbanRoomMember,
} from '../functions/api/_lib/rooms-api';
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
const TOK9 = 'chat_tok-uid9';

async function seedToken(
  db: FakeDb,
  tokenText: string,
  uid: string,
  rooms: string[]
) {
  const hash = await sha256Hex(tokenText);
  db.docs.set(`botTokens/${hash}`, {
    uid,
    tokenId: `tok-${uid}`,
    rooms,
    revoked: false,
    lastUsedAt: null,
  });
  return hash;
}

async function seedWorld() {
  const db = newFakeDb();
  db.docs.set('platformConfig/chatapi', {
    readApiEnabled: true,
    writeApiEnabled: true,
    webhooksEnabled: true,
  });
  db.docs.set('rooms/room1', {
    name: 'غرفة الاختبار',
    code: 'CODE1',
    creatorUid: 'uid1',
    creatorToken: 'ct-room1',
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
  db.docs.set('users/uid1', { username: 'muadh', status: 'active' });
  db.docs.set('users/uid2', { username: 'frame', status: 'active' });
  db.docs.set('users/uid9', { username: 'stranger', status: 'active' });
  await seedToken(db, TOK1, 'uid1', ['room1']);
  await seedToken(db, TOK2, 'uid2', ['room1']);
  await seedToken(db, TOK9, 'uid9', ['room1']);
  db.docs.set('rooms/room1/messages/msg1', {
    senderName: 'فريم',
    memberId: 'mem2',
    senderUid: 'uid2',
    text: 'رسالة مسيئة',
    roomCode: 'CODE1',
    ts: T0,
  });
  db.docs.set('rooms/room1/messages/msg2', {
    senderName: 'معاذ',
    memberId: 'mem1',
    senderUid: 'uid1',
    text: 'رسالة المنشئ',
    roomCode: 'CODE1',
    ts: T0,
  });
  const fake = makeFakeKv();
  return { db, ...fake };
}

type World = Awaited<ReturnType<typeof seedWorld>>;

function depsFor(world: World, nowMs: number) {
  const delivered: Array<{ url: string; init: any }> = [];
  return {
    ...guardDepsFor(world.db, world.kv, nowMs),
    deliverFetch: (async () => ({ status: 200 })) as unknown as typeof fetch,
    sleep: async () => {},
    _delivered: delivered,
  } as any;
}

const idAuth = (uid: string) => `Bearer id-${uid}`;

async function memberStatus(world: World, memberId: string, nowMs: number) {
  const res = await listRoomMembers(
    TEST_ENV,
    'room1',
    idAuth('uid1'),
    depsFor(world, nowMs)
  );
  const members = (res.payload as any).members as Array<{
    id: string;
    status: string;
  }>;
  return members.find((m) => m.id === memberId)?.status;
}

describe('ITEM2 reports — submit + list', () => {
  test('1. member reports another member message → 201', async () => {
    const world = await seedWorld();
    const res = await submitRoomReport(
      TEST_ENV,
      'room1',
      { messageId: 'msg1', reason: 'abuse', details: 'إساءة واضحة' },
      idAuth('uid1'),
      depsFor(world, NOW)
    );
    expect(res.status).toBe(201);
    expect((res.payload as any).ok).toBe(true);
    expect(typeof (res.payload as any).reportId).toBe('string');
  });

  test('2. creator lists reports → 200, reporter uid never exposed', async () => {
    const world = await seedWorld();
    await submitRoomReport(
      TEST_ENV,
      'room1',
      { messageId: 'msg1', reason: 'spam' },
      idAuth('uid1'),
      depsFor(world, NOW)
    );
    const res = await listRoomReports(
      TEST_ENV,
      'room1',
      idAuth('uid1'),
      depsFor(world, NOW)
    );
    expect(res.status).toBe(200);
    const reports = (res.payload as any).reports as Array<Record<string, unknown>>;
    expect(reports.length).toBe(1);
    expect(reports[0].messageId).toBe('msg1');
    expect(reports[0].reporterName).toBe('معاذ');
    expect(reports[0].reason).toBe('spam');
    expect('reporterUid' in (reports[0] as object)).toBe(false);
    expect(JSON.stringify(reports[0])).not.toContain('uid1');
  });

  test('3. duplicate report by same reporter → 200 already-reported, no duplicate', async () => {
    const world = await seedWorld();
    const deps = depsFor(world, NOW);
    const first = await submitRoomReport(
      TEST_ENV,
      'room1',
      { messageId: 'msg1', reason: 'abuse' },
      idAuth('uid1'),
      deps
    );
    expect(first.status).toBe(201);
    const second = await submitRoomReport(
      TEST_ENV,
      'room1',
      { messageId: 'msg1', reason: 'spam' },
      idAuth('uid1'),
      depsFor(world, NOW + 3000)
    );
    expect(second.status).toBe(200);
    expect((second.payload as any).alreadyReported).toBe(true);
    const listed = await listRoomReports(
      TEST_ENV,
      'room1',
      idAuth('uid1'),
      depsFor(world, NOW + 4000)
    );
    expect(((listed.payload as any).reports as unknown[]).length).toBe(1);
  });

  test('4. invalid reason → 400; own message → 400; missing message → 404', async () => {
    const world = await seedWorld();
    const badReason = await submitRoomReport(
      TEST_ENV,
      'room1',
      { messageId: 'msg1', reason: 'hate' },
      idAuth('uid1'),
      depsFor(world, NOW)
    );
    expect(badReason.status).toBe(400);
    const own = await submitRoomReport(
      TEST_ENV,
      'room1',
      { messageId: 'msg1', reason: 'abuse' },
      idAuth('uid2'),
      depsFor(world, NOW)
    );
    expect(own.status).toBe(400);
    const missing = await submitRoomReport(
      TEST_ENV,
      'room1',
      { messageId: 'nope', reason: 'abuse' },
      idAuth('uid1'),
      depsFor(world, NOW)
    );
    expect(missing.status).toBe(404);
  });

  test('5. non-member report → 403; non-creator list → 403; no auth → 401', async () => {
    const world = await seedWorld();
    const nonMember = await submitRoomReport(
      TEST_ENV,
      'room1',
      { messageId: 'msg1', reason: 'abuse' },
      idAuth('uid9'),
      depsFor(world, NOW)
    );
    expect(nonMember.status).toBe(403);
    const nonCreatorList = await listRoomReports(
      TEST_ENV,
      'room1',
      idAuth('uid2'),
      depsFor(world, NOW)
    );
    expect(nonCreatorList.status).toBe(403);
    const noAuth = await submitRoomReport(
      TEST_ENV,
      'room1',
      { messageId: 'msg1', reason: 'abuse' },
      null,
      depsFor(world, NOW)
    );
    expect(noAuth.status).toBe(401);
  });
});

describe('ITEM2 ban / unban', () => {
  test('1. creator bans a member → 200 and status banned', async () => {
    const world = await seedWorld();
    const res = await banRoomMember(
      TEST_ENV,
      'room1',
      'mem2',
      idAuth('uid1'),
      depsFor(world, NOW)
    );
    expect(res.status).toBe(200);
    expect((res.payload as any).banned).toBe(true);
    expect(await memberStatus(world, 'mem2', NOW)).toBe('banned');
  });

  test('2. banned member cannot read or send', async () => {
    const world = await seedWorld();
    await banRoomMember(TEST_ENV, 'room1', 'mem2', idAuth('uid1'), depsFor(world, NOW));
    const read = await fetchRoomMessagesPage(
      TEST_ENV,
      { roomId: 'room1' },
      `Bearer ${TOK2}`,
      depsFor(world, NOW + 3000)
    );
    expect(read.status).toBe(403);
    const send = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', text: 'أنا محظور' },
      `Bearer ${TOK2}`,
      depsFor(world, NOW + 6000)
    );
    expect(send.status).toBe(403);
  });

  test('3. banned member cannot rejoin by code or by request', async () => {
    const world = await seedWorld();
    await banRoomMember(TEST_ENV, 'room1', 'mem2', idAuth('uid1'), depsFor(world, NOW));
    const byCode = await submitJoinRequest(
      TEST_ENV,
      'room1',
      { roomCode: 'CODE1', name: 'فريم' },
      idAuth('uid2'),
      depsFor(world, NOW + 3000)
    );
    expect(byCode.status).toBe(400);
    expect((byCode.payload as any).error).toContain('حظر');
    const byRequest = await submitJoinRequest(
      TEST_ENV,
      'room1',
      { name: 'فريم' },
      idAuth('uid2'),
      depsFor(world, NOW + 6000)
    );
    expect(byRequest.status).toBe(400);
    expect((byRequest.payload as any).error).toContain('حظر');
  });

  test('4. creator cannot approve a banned member pending request', async () => {
    const world = await seedWorld();
    // Request created BEFORE the ban.
    world.db.docs.set('rooms/room1/joinRequests/req-old', {
      name: 'فريم',
      roomCode: '',
      uid: 'uid2',
      createdAt: T0,
    });
    await banRoomMember(TEST_ENV, 'room1', 'mem2', idAuth('uid1'), depsFor(world, NOW));
    const res = await approveJoinRequest(
      TEST_ENV,
      'room1',
      'req-old',
      idAuth('uid1'),
      depsFor(world, NOW + 3000)
    );
    expect(res.status).toBe(400);
    expect((res.payload as any).error).toContain('محظور');
  });

  test('5. guards: non-creator → 403; ban creator → 400; double ban → 400', async () => {
    const world = await seedWorld();
    const nonCreator = await banRoomMember(
      TEST_ENV, 'room1', 'mem1', idAuth('uid2'), depsFor(world, NOW)
    );
    expect(nonCreator.status).toBe(403);
    const banCreator = await banRoomMember(
      TEST_ENV, 'room1', 'mem1', idAuth('uid1'), depsFor(world, NOW)
    );
    expect(banCreator.status).toBe(400);
    await banRoomMember(TEST_ENV, 'room1', 'mem2', idAuth('uid1'), depsFor(world, NOW));
    const again = await banRoomMember(
      TEST_ENV, 'room1', 'mem2', idAuth('uid1'), depsFor(world, NOW + 3000)
    );
    expect(again.status).toBe(400);
  });

  test('6. unban restores the member: rejoin by code succeeds', async () => {
    const world = await seedWorld();
    await banRoomMember(TEST_ENV, 'room1', 'mem2', idAuth('uid1'), depsFor(world, NOW));
    const unban = await unbanRoomMember(
      TEST_ENV, 'room1', 'mem2', idAuth('uid1'), depsFor(world, NOW + 3000)
    );
    expect(unban.status).toBe(200);
    expect((unban.payload as any).unbanned).toBe(true);
    expect(await memberStatus(world, 'mem2', NOW + 4000)).toBe('approved');
    const rejoin = await submitJoinRequest(
      TEST_ENV,
      'room1',
      { roomCode: 'CODE1', name: 'فريم' },
      idAuth('uid2'),
      depsFor(world, NOW + 6000)
    );
    expect(rejoin.status).toBe(200);
    expect((rejoin.payload as any).kind).toBe('joined');
    const again = await unbanRoomMember(
      TEST_ENV, 'room1', 'mem2', idAuth('uid1'), depsFor(world, NOW + 9000)
    );
    expect(again.status).toBe(400);
  });
});

describe('ITEM2 per-minute send burst limit (20/min)', () => {
  // Minute bucket: start 1 s into a minute, sends 2 s apart → 20 sends
  // land at seconds 1..39 of the same minute; the 21st (second 41)
  // must 429; the next minute must allow again.
  const minuteStart = Math.floor(NOW / 60000) * 60000 + 1000;

  test('1. twenty sends pass, the 21st in the same minute → 429', async () => {
    const world = await seedWorld();
    for (let i = 0; i < 20; i++) {
      const res = await handleSendMessage(
        TEST_ENV,
        { roomId: 'room1', text: `رسالة ${i + 1}` },
        `Bearer ${TOK2}`,
        depsFor(world, minuteStart + i * 2000)
      );
      expect(res.status).toBe(201);
    }
    const over = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', text: 'رسالة 21' },
      `Bearer ${TOK2}`,
      depsFor(world, minuteStart + 20 * 2000)
    );
    expect(over.status).toBe(429);
    expect((over.payload as any).error).toContain('دقيقة');
    expect(over.retryAfterSeconds).toBeGreaterThan(0);
  });

  test('2. the next minute allows sending again', async () => {
    const world = await seedWorld();
    for (let i = 0; i < 20; i++) {
      await handleSendMessage(
        TEST_ENV,
        { roomId: 'room1', text: `رسالة ${i + 1}` },
        `Bearer ${TOK2}`,
        depsFor(world, minuteStart + i * 2000)
      );
    }
    const next = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', text: 'دقيقة جديدة' },
      `Bearer ${TOK2}`,
      depsFor(world, minuteStart + 61000)
    );
    expect(next.status).toBe(201);
  });

  test('3. normal use (5 sends) is untouched, and edits are not burst-limited', async () => {
    const world = await seedWorld();
    for (let i = 0; i < 5; i++) {
      const res = await handleSendMessage(
        TEST_ENV,
        { roomId: 'room1', text: `عادي ${i + 1}` },
        `Bearer ${TOK2}`,
        depsFor(world, minuteStart + i * 2000)
      );
      expect(res.status).toBe(201);
    }
    // Fill the burst with 15 more sends, then an edit must still pass.
    for (let i = 5; i < 20; i++) {
      await handleSendMessage(
        TEST_ENV,
        { roomId: 'room1', text: `ملء ${i + 1}` },
        `Bearer ${TOK2}`,
        depsFor(world, minuteStart + i * 2000)
      );
    }
    const edit = await handleEditMessage(
      TEST_ENV,
      { roomId: 'room1', messageId: 'msg1', text: 'معدّلة بعد الامتلاء' },
      `Bearer ${TOK2}`,
      depsFor(world, minuteStart + 20 * 2000)
    );
    expect(edit.status).toBe(200);
  });
});

// --- D1 store: the new methods on the real (sqlite) backend -----------
const D1_SCHEMA =
  readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0006_room_reports.sql', import.meta.url), 'utf-8');

async function seedD1Store() {
  const d1 = createSqliteD1(D1_SCHEMA);
  const store = new D1ChatStore(d1);
  await store.putRoom('room1', {
    name: 'غرفة الاختبار',
    code: 'CODE1',
    creatorToken: 'ct-room1',
    creatorUid: 'uid1',
    createdAt: new Date(NOW - 60000),
    updatedAt: new Date(NOW - 60000),
  });
  await store.putRoomMember('room1', 'mem1', {
    name: 'معاذ',
    status: 'approved',
    roomCode: 'CODE1',
    isCreator: true,
    userId: 'uid1',
    proofId: 'p0',
    createdAt: new Date(NOW - 60000),
    updatedAt: new Date(NOW - 60000),
  });
  await store.putRoomMember('room1', 'mem2', {
    name: 'فريم',
    status: 'approved',
    roomCode: 'CODE1',
    isCreator: false,
    userId: 'uid2',
    proofId: 'p0',
    createdAt: new Date(NOW - 60000),
    updatedAt: new Date(NOW - 60000),
  });
  await store.putUserRoomEntry('uid2', 'room1', {
    roomId: 'room1',
    roomName: 'غرفة الاختبار',
    role: 'member',
    roomCode: 'CODE1',
    memberId: 'mem2',
    memberName: 'فريم',
    updatedAt: new Date(NOW - 60000),
  });
  await store.createMessage('room1', 'msg1', {
    senderName: 'فريم',
    memberId: 'mem2',
    senderUid: 'uid2',
    text: 'رسالة مسيئة',
    roomCode: 'CODE1',
    ts: new Date(NOW - 60000),
  });
  return { d1, store };
}

describe('ITEM2 D1 store — reports + ban bundles', () => {
  test('1. createReport / listReports round-trip', async () => {
    const { store } = await seedD1Store();
    const ok = await store.createReport('room1', 'rep1', {
      messageId: 'msg1',
      reporterUid: 'uid1',
      reporterName: 'معاذ',
      reason: 'abuse',
      details: 'إساءة واضحة',
      createdAt: new Date(NOW),
    });
    expect(ok).toBe(true);
    const reports = await store.listReports('room1');
    expect(reports.length).toBe(1);
    expect(reports[0].id).toBe('rep1');
    expect(reports[0].data.messageId).toBe('msg1');
    expect(reports[0].data.reporterUid).toBe('uid1');
    expect(reports[0].data.reason).toBe('abuse');
    expect(reports[0].data.createdAt instanceof Date).toBe(true);
  });

  test('2. banMemberBundle sets banned + role removed; unban restores', async () => {
    const { store } = await seedD1Store();
    const ts = new Date(NOW);
    const banned = await store.banMemberBundle(
      'room1', 'mem2', 'uid2', 'h1',
      { memberId: 'mem2', memberName: 'فريم', eventType: 'banned', roomCode: 'CODE1', proofId: 'proof-ban', ts },
      'proof-ban',
      { creatorToken: 'ct-room1', action: 'ban', targetId: 'mem2', ts }
    );
    expect(banned).toBe(true);
    expect((await store.getRoomMember('room1', 'mem2'))?.data.status).toBe('banned');
    expect((await store.getUserRoomEntry('uid2', 'room1'))?.data.role).toBe('removed');
    // A banned member is invisible to the approved-only lookup.
    expect(await store.findRoomMemberByUser('room1', 'uid2')).toBe(null);
    const unbanned = await store.unbanMemberBundle(
      'room1', 'mem2', 'uid2', 'h2',
      { memberId: 'mem2', memberName: 'فريم', eventType: 'unbanned', roomCode: 'CODE1', proofId: 'proof-unban', ts },
      'proof-unban',
      { creatorToken: 'ct-room1', action: 'unban', targetId: 'mem2', ts }
    );
    expect(unbanned).toBe(true);
    expect((await store.getRoomMember('room1', 'mem2'))?.data.status).toBe('approved');
    expect((await store.getUserRoomEntry('uid2', 'room1'))?.data.role).toBe('member');
    expect((await store.findRoomMemberByUser('room1', 'uid2'))?.id).toBe('mem2');
  });
});
