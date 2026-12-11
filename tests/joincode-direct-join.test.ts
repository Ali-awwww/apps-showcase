// SPEC-JOINCODE-1.0.0 §7 — the room code IS the invitation: a valid code
// joins directly (kind:'joined'), a code-less body is a join request
// (kind:'pending'). Server contract tests run the same calls against the
// Firestore reference store and the D1 store and compare masked payloads;
// client tests mock fetch like tests/joinfix-client-body.test.ts.
// Local-only: fake stores + in-memory KV, never the live D1.
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  approveJoinRequest,
  getJoinDecision,
  getRoomVersion,
  listJoinRequests,
  listMyRooms,
  listRoomMembers,
  rejectJoinRequest,
  removeRoomMember,
  submitJoinRequest,
} from '../functions/api/_lib/rooms-api';
import {
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const SCHEMA =
  readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8');

const NOW = 1780000000000;
const ROOM = 'room1';
const CODE = '12345678';

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1',
    'id-uid2': 'uid2',
    'id-uid3': 'uid3',
    'id-uid4': 'uid4',
    'id-uid5': 'uid5',
    'id-uid9': 'uid9',
  };
  return Promise.resolve(map[t] ?? null);
}

async function seedFirestore(db: FakeDb) {
  const put = (path: string, data: Record<string, unknown>) => {
    db.docs.set(path, data);
  };
  put('platformConfig/chatapi', {
    readApiEnabled: true,
    writeApiEnabled: true,
    webhooksEnabled: true,
  });
  put('platformConfig/developer', { uid: 'uid9' });
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'bob'],
    ['uid3', 'charlie'],
    ['uid4', 'dave'],
    ['uid5', 'erin'],
  ] as const) {
    put(`users/${uid}`, {
      uid,
      username: name,
      usernameLower: name,
      displayName: name[0].toUpperCase() + name.slice(1),
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });
  }
  put('rooms/room1', {
    name: 'Room One',
    description: 'desc',
    code: CODE,
    creatorToken: 'tok1',
    creatorUid: 'uid1',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('users/uid1/rooms/room1', {
    roomId: 'room1',
    roomName: 'Room One',
    role: 'creator',
    roomCode: CODE,
    creatorToken: 'tok1',
    memberId: 'm1',
    memberName: 'Alice',
    updatedAt: new Date(1000),
  });
  put('users/uid2/rooms/room1', {
    roomId: 'room1',
    roomName: 'Room One',
    role: 'member',
    roomCode: CODE,
    memberId: 'm2',
    memberName: 'Bob',
    updatedAt: new Date(1000),
  });
  put('rooms/room1/members/m1', {
    name: 'Alice',
    status: 'approved',
    roomCode: CODE,
    isCreator: true,
    userId: 'uid1',
    proofId: 'initial_room_creation',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('rooms/room1/members/m2', {
    name: 'Bob',
    status: 'approved',
    roomCode: CODE,
    isCreator: false,
    userId: 'uid2',
    avatarType: 'icon',
    avatarIcon: 'shield',
    proofId: 'p2',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
}

async function seedD1(d1: ReturnType<typeof createSqliteD1>) {
  const run = async (sql: string, ...params: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...params).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify({ readApiEnabled: true, writeApiEnabled: true, webhooksEnabled: true })
  );
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('developer', ?, 1000)",
    JSON.stringify({ uid: 'uid9' })
  );
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'bob'],
    ['uid3', 'charlie'],
    ['uid4', 'dave'],
    ['uid5', 'erin'],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
      uid,
      name,
      name,
      name[0].toUpperCase() + name.slice(1),
      0
    );
  }
  await run(
    "INSERT INTO rooms (room_id, name, description, code, creator_token, creator_uid, created_at, updated_at) VALUES ('room1', 'Room One', 'desc', '12345678', 'tok1', 'uid1', 1000, 1000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, creator_token, member_id, member_name, updated_at) VALUES ('uid1', 'room1', 'Room One', 'creator', '12345678', 'tok1', 'm1', 'Alice', 1000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, member_id, member_name, updated_at) VALUES ('uid2', 'room1', 'Room One', 'member', '12345678', 'm2', 'Bob', 1000)"
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m1', 'room1', 'Alice', 'approved', '12345678', 1, 'uid1', 'initial_room_creation', 1000, 1000)"
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, avatar_type, avatar_icon, proof_id, created_at, updated_at) VALUES ('m2', 'room1', 'Bob', 'approved', '12345678', 0, 'uid2', 'icon', 'shield', 'p2', 1000, 1000)"
  );
}

interface Side {
  env: Record<string, string>;
  deps: any;
  db?: FakeDb;
  d1?: ReturnType<typeof createSqliteD1>;
}

async function makeWorlds(): Promise<{ fs: Side; d1: Side }> {
  const db = newFakeDb();
  await seedFirestore(db);
  const fsKv = makeFakeKv();
  const fsDeps: any = { ...guardDepsFor(db, fsKv.kv, NOW), verifyIdToken };
  const d1 = createSqliteD1(SCHEMA);
  await seedD1(d1);
  const d1Kv = makeFakeKv();
  const d1Deps: any = {
    store: new D1ChatStore(d1),
    kv: d1Kv.kv,
    nowMs: NOW,
    verifyIdToken,
  };
  return {
    fs: { env: { CHAT_ALLOW_FIRESTORE_FALLBACK: '1' }, deps: fsDeps, db },
    d1: { env: {}, deps: d1Deps, d1 },
  };
}

function mask(res: any, keys: string[]) {
  const p = { ...(res.payload as any) };
  for (const k of keys) if (k in p) p[k] = 'X';
  return { status: res.status, payload: p };
}

function expectIdentical(a: any, b: any) {
  expect(a.status).toBe(b.status);
  expect(JSON.stringify(a.payload)).toBe(JSON.stringify(b.payload));
}

function auth(uid: string) {
  return `Bearer id-${uid}`;
}

async function membersOf(side: Side) {
  const res = await listRoomMembers(side.env, ROOM, auth('uid1'), side.deps);
  return (res.payload as any).members as Array<Record<string, unknown>>;
}

async function requestsOf(side: Side) {
  const res = await listJoinRequests(side.env, ROOM, auth('uid1'), side.deps);
  return {
    requests: (res.payload as any).requests as Array<Record<string, unknown>>,
    history: (res.payload as any).history as Array<Record<string, unknown>>,
  };
}

async function myRole(side: Side, uid: string): Promise<string | null> {
  const res = await listMyRooms(side.env, auth(uid), side.deps);
  const rows = (res.payload as any).rooms as Array<Record<string, unknown>>;
  const row = rows.find((r) => r.roomId === ROOM);
  return row ? String(row.role) : null;
}

async function membersVersionOf(side: Side): Promise<number> {
  const res = await getRoomVersion(side.env, ROOM, auth('uid1'), side.deps);
  return (res.payload as any).membersVersion as number;
}

describe('JOINCODE server — direct join by code vs code-less request (§7.1)', () => {
  test('1. valid code + new user → 201 kind joined, member + history + version, no request', async () => {
    const w = await makeWorlds();
    const fs = await submitJoinRequest(w.fs.env, ROOM, { name: 'Charlie', roomCode: CODE }, auth('uid3'), w.fs.deps);
    const d1 = await submitJoinRequest(w.d1.env, ROOM, { name: 'Charlie', roomCode: CODE }, auth('uid3'), w.d1.deps);
    expect(fs.status).toBe(201);
    expect(mask(fs, ['memberId'])).toEqual(mask(d1, ['memberId']));
    expect((fs.payload as any).kind).toBe('joined');
    expect((fs.payload as any).room).toEqual({ id: ROOM, name: 'Room One' });
    expect(typeof (fs.payload as any).memberId).toBe('string');
    for (const side of [w.fs, w.d1]) {
      const members = await membersOf(side);
      expect(members.map((m) => m.name).sort()).toEqual(['Alice', 'Bob', 'Charlie']);
      const charlie = members.find((m) => m.userId === 'uid3');
      expect(charlie?.status).toBe('approved');
      expect(charlie?.roomCode).toBe(CODE);
      expect(await myRole(side, 'uid3')).toBe('member');
      const { requests, history } = await requestsOf(side);
      expect(requests).toHaveLength(0);
      expect(history.some((h) => h.memberName === 'Charlie' && h.eventType === 'joined')).toBe(true);
    }
    // D1 bumps members_version; the Firestore reference store carries
    // no version counter (same known divergence as approveJoinBundle).
    expect(await membersVersionOf(w.d1)).toBe(1);
    expect(await membersVersionOf(w.fs)).toBe(0);
  });

  test('2. wrong code → 400 «الرمز غير صحيح», no member, no request, no version bump', async () => {
    const w = await makeWorlds();
    const fsRes = await submitJoinRequest(w.fs.env, ROOM, { name: 'Dave', roomCode: '00000000' }, auth('uid4'), w.fs.deps);
    const d1Res = await submitJoinRequest(w.d1.env, ROOM, { name: 'Dave', roomCode: '00000000' }, auth('uid4'), w.d1.deps);
    expectIdentical(fsRes, d1Res);
    expect(fsRes.status).toBe(400);
    expect((fsRes.payload as any).error).toBe('الرمز غير صحيح');
    for (const side of [w.fs, w.d1]) {
      expect((await membersOf(side)).map((m) => m.name).sort()).toEqual(['Alice', 'Bob']);
      expect((await requestsOf(side)).requests).toHaveLength(0);
      expect(await membersVersionOf(side)).toBe(0);
    }
  });

  test('3. missing room + code → 400 «الرمز غير صحيح» (no distinction)', async () => {
    const w = await makeWorlds();
    const fsRes = await submitJoinRequest(w.fs.env, 'nope', { name: 'Dave', roomCode: CODE }, auth('uid4'), w.fs.deps);
    const d1Res = await submitJoinRequest(w.d1.env, 'nope', { name: 'Dave', roomCode: CODE }, auth('uid4'), w.d1.deps);
    expectIdentical(fsRes, d1Res);
    expect(fsRes.status).toBe(400);
  });

  test('4. no code + existing room → 201 kind pending, request stored with room_code empty, creator approve works', async () => {
    const w = await makeWorlds();
    const fs = await submitJoinRequest(w.fs.env, ROOM, { name: 'Charlie' }, auth('uid3'), w.fs.deps);
    const d1 = await submitJoinRequest(w.d1.env, ROOM, { name: 'Charlie' }, auth('uid3'), w.d1.deps);
    expect(fs.status).toBe(201);
    expect(mask(fs, ['requestId'])).toEqual(mask(d1, ['requestId']));
    expect((fs.payload as any).kind).toBe('pending');
    // Stored request carries room_code '' (D10).
    const d1Rows = await w.d1.d1!.prepare('SELECT room_code FROM join_requests WHERE room_id = ?').bind(ROOM).all<{ room_code: string }>();
    expect(d1Rows.results.map((r) => r.room_code)).toEqual(['']);
    const fsReqDoc = [...w.fs.db!.docs.entries()].find(([p]) => p.startsWith(`rooms/${ROOM}/joinRequests/`));
    expect((fsReqDoc?.[1] as any)?.roomCode).toBe('');
    for (const side of [w.fs, w.d1]) {
      expect(await myRole(side, 'uid3')).toBe('pending');
      expect((await requestsOf(side)).requests).toHaveLength(1);
    }
    // Creator approval still works exactly as before.
    const fsReq = (fs.payload as any).requestId as string;
    const d1Req = (d1.payload as any).requestId as string;
    const fsAppr = await approveJoinRequest(w.fs.env, ROOM, fsReq, auth('uid1'), w.fs.deps);
    const d1Appr = await approveJoinRequest(w.d1.env, ROOM, d1Req, auth('uid1'), w.d1.deps);
    expect(mask(fsAppr, ['memberId'])).toEqual(mask(d1Appr, ['memberId']));
    expect(fsAppr.status).toBe(200);
    const fsDec = await getJoinDecision(w.fs.env, ROOM, fsReq, auth('uid3'), w.fs.deps);
    const d1Dec = await getJoinDecision(w.d1.env, ROOM, d1Req, auth('uid3'), w.d1.deps);
    expect((fsDec.payload as any).decision?.status).toBe('approved');
    expect((d1Dec.payload as any).decision?.status).toBe('approved');
    for (const side of [w.fs, w.d1]) {
      expect((await membersOf(side)).map((m) => m.name).sort()).toEqual(['Alice', 'Bob', 'Charlie']);
    }
  });

  test('5. no code + missing room → 404 «الغرفة غير موجودة.»', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await submitJoinRequest(w.fs.env, 'nope', { name: 'Dave' }, auth('uid4'), w.fs.deps),
      await submitJoinRequest(w.d1.env, 'nope', { name: 'Dave' }, auth('uid4'), w.d1.deps)
    );
    expect(
      (await submitJoinRequest(w.fs.env, 'nope', { name: 'Dave' }, auth('uid4'), w.fs.deps)).payload
    ).toEqual({ ok: false, error: 'الغرفة غير موجودة.' });
  });

  test('6. valid code + creator → 400 creator message', async () => {
    const w = await makeWorlds();
    const fsRes = await submitJoinRequest(w.fs.env, ROOM, { name: 'Alice', roomCode: CODE }, auth('uid1'), w.fs.deps);
    const d1Res = await submitJoinRequest(w.d1.env, ROOM, { name: 'Alice', roomCode: CODE }, auth('uid1'), w.d1.deps);
    expectIdentical(fsRes, d1Res);
    expect(fsRes.payload).toEqual({ ok: false, error: 'أنت منشئ هذه الغرفة ولا تحتاج إلى طلب دخول.' });
  });

  test('7. valid code + approved member → 200 kind joined, same memberId, no duplicate', async () => {
    const w = await makeWorlds();
    const fs = await submitJoinRequest(w.fs.env, ROOM, { name: 'Bob', roomCode: CODE }, auth('uid2'), w.fs.deps);
    const d1 = await submitJoinRequest(w.d1.env, ROOM, { name: 'Bob', roomCode: CODE }, auth('uid2'), w.d1.deps);
    expect(fs.status).toBe(200);
    expect(mask(fs, ['memberId'])).toEqual(mask(d1, ['memberId']));
    expect((fs.payload as any).kind).toBe('joined');
    expect((fs.payload as any).memberId).toBe('m2');
    expect((d1.payload as any).memberId).toBe('m2');
    for (const side of [w.fs, w.d1]) {
      expect((await membersOf(side))).toHaveLength(2);
      expect(await membersVersionOf(side)).toBe(0);
    }
  });

  test('8. valid code + removed member → 400 «تم إخراجك من هذه الغرفة.»; stays removed', async () => {
    const w = await makeWorlds();
    for (const side of [w.fs, w.d1]) {
      const removed = await removeRoomMember(side.env, ROOM, 'm2', auth('uid1'), side.deps);
      expect(removed.status).toBe(200);
    }
    const fsRes = await submitJoinRequest(w.fs.env, ROOM, { name: 'Bob', roomCode: CODE }, auth('uid2'), w.fs.deps);
    const d1Res = await submitJoinRequest(w.d1.env, ROOM, { name: 'Bob', roomCode: CODE }, auth('uid2'), w.d1.deps);
    expectIdentical(fsRes, d1Res);
    expect(fsRes.payload).toEqual({ ok: false, error: 'تم إخراجك من هذه الغرفة.' });
    for (const side of [w.fs, w.d1]) {
      expect(await myRole(side, 'uid2')).toBe('removed');
      expect((await membersOf(side)).filter((m) => m.userId === 'uid2' && m.status === 'approved')).toHaveLength(0);
    }
  });

  test('9. valid code + pending request → 201 joined AND the pending request is deleted', async () => {
    const w = await makeWorlds();
    for (const side of [w.fs, w.d1]) {
      const req = await submitJoinRequest(side.env, ROOM, { name: 'Charlie' }, auth('uid3'), side.deps);
      expect(req.status).toBe(201);
      expect((req.payload as any).kind).toBe('pending');
    }
    const fs = await submitJoinRequest(w.fs.env, ROOM, { name: 'Charlie', roomCode: CODE }, auth('uid3'), w.fs.deps);
    const d1 = await submitJoinRequest(w.d1.env, ROOM, { name: 'Charlie', roomCode: CODE }, auth('uid3'), w.d1.deps);
    expect(fs.status).toBe(201);
    expect(mask(fs, ['memberId'])).toEqual(mask(d1, ['memberId']));
    for (const side of [w.fs, w.d1]) {
      expect((await requestsOf(side)).requests).toHaveLength(0);
      expect(await myRole(side, 'uid3')).toBe('member');
      expect((await membersOf(side)).map((m) => m.name).sort()).toEqual(['Alice', 'Bob', 'Charlie']);
    }
  });

  test('10. valid code + previously rejected → 201 joined (D7)', async () => {
    const w = await makeWorlds();
    for (const side of [w.fs, w.d1]) {
      const req = await submitJoinRequest(side.env, ROOM, { name: 'Dave' }, auth('uid4'), side.deps);
      expect(req.status).toBe(201);
      const rej = await rejectJoinRequest(side.env, ROOM, (req.payload as any).requestId, auth('uid1'), side.deps);
      expect(rej.status).toBe(200);
      expect(await myRole(side, 'uid4')).toBe('rejected');
    }
    const fs = await submitJoinRequest(w.fs.env, ROOM, { name: 'Dave', roomCode: CODE }, auth('uid4'), w.fs.deps);
    const d1 = await submitJoinRequest(w.d1.env, ROOM, { name: 'Dave', roomCode: CODE }, auth('uid4'), w.d1.deps);
    expect(fs.status).toBe(201);
    expect(mask(fs, ['memberId'])).toEqual(mask(d1, ['memberId']));
    expect((fs.payload as any).kind).toBe('joined');
    for (const side of [w.fs, w.d1]) {
      expect(await myRole(side, 'uid4')).toBe('member');
    }
  });

  test('11. two code-less requests, same user → second 200 kind pending, same requestId, one row', async () => {
    const w = await makeWorlds();
    const fs1 = await submitJoinRequest(w.fs.env, ROOM, { name: 'Charlie' }, auth('uid3'), w.fs.deps);
    const d11 = await submitJoinRequest(w.d1.env, ROOM, { name: 'Charlie' }, auth('uid3'), w.d1.deps);
    expect(fs1.status).toBe(201);
    const fs2 = await submitJoinRequest(w.fs.env, ROOM, { name: 'Charlie' }, auth('uid3'), w.fs.deps);
    const d12 = await submitJoinRequest(w.d1.env, ROOM, { name: 'Charlie' }, auth('uid3'), w.d1.deps);
    expect(fs2.status).toBe(200);
    expect(mask(fs2, ['requestId'])).toEqual(mask(d12, ['requestId']));
    expect((fs2.payload as any).requestId).toBe((fs1.payload as any).requestId);
    expect((d12.payload as any).requestId).toBe((d11.payload as any).requestId);
    for (const side of [w.fs, w.d1]) {
      expect((await requestsOf(side)).requests).toHaveLength(1);
    }
  });

  test('12. taken icon in direct join → new member gets a free icon (server re-resolves)', async () => {
    const w = await makeWorlds();
    // Bob (m2) already holds 'shield'; Charlie asks for it.
    const fs = await submitJoinRequest(
      w.fs.env, ROOM,
      { name: 'Charlie', roomCode: CODE, avatar: { avatarType: 'icon', avatarIcon: 'shield' } },
      auth('uid3'), w.fs.deps
    );
    const d1 = await submitJoinRequest(
      w.d1.env, ROOM,
      { name: 'Charlie', roomCode: CODE, avatar: { avatarType: 'icon', avatarIcon: 'shield' } },
      auth('uid3'), w.d1.deps
    );
    expect(fs.status).toBe(201);
    expect(mask(fs, ['memberId'])).toEqual(mask(d1, ['memberId']));
    const fsMembers = await membersOf(w.fs);
    const d1Members = await membersOf(w.d1);
    const fsCharlie = fsMembers.find((m) => m.userId === 'uid3');
    const d1Charlie = d1Members.find((m) => m.userId === 'uid3');
    expect(fsCharlie?.avatarIcon).not.toBe('shield');
    expect(d1Charlie?.avatarIcon).not.toBe('shield');
    expect(fsCharlie?.avatarIcon).toBe(d1Charlie?.avatarIcon);
    // No two approved members share the same preset icon.
    for (const members of [fsMembers, d1Members]) {
      const icons = members.filter((m) => m.status === 'approved' && m.avatarType === 'icon').map((m) => m.avatarIcon);
      expect(new Set(icons).size).toBe(icons.length);
    }
  });

  test('14. coarse rate limit: two code joins within 2s, same user+room → second 429', async () => {
    const w = await makeWorlds();
    const fs1 = await submitJoinRequest(w.fs.env, ROOM, { name: 'Erin', roomCode: CODE }, auth('uid5'), w.fs.deps);
    expect(fs1.status).toBe(201);
    const fs2 = await submitJoinRequest(w.fs.env, ROOM, { name: 'Erin', roomCode: CODE }, auth('uid5'), w.fs.deps);
    const d11 = await submitJoinRequest(w.d1.env, ROOM, { name: 'Erin', roomCode: CODE }, auth('uid5'), w.d1.deps);
    expect(d11.status).toBe(201);
    const d12 = await submitJoinRequest(w.d1.env, ROOM, { name: 'Erin', roomCode: CODE }, auth('uid5'), w.d1.deps);
    expect(fs2.status).toBe(429);
    expect(d12.status).toBe(429);
    expect((fs2.payload as any).error).toBe('فحص سريع جداً — انتظر قليلاً ثم أعد المحاولة.');
    expect((d12.payload as any).error).toBe('فحص سريع جداً — انتظر قليلاً ثم أعد المحاولة.');
  });

  test('15. invalid room id + bad name + unauthenticated are byte-identical errors', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await submitJoinRequest(w.fs.env, 'bad id!', { name: 'Dave', roomCode: CODE }, auth('uid4'), w.fs.deps),
      await submitJoinRequest(w.d1.env, 'bad id!', { name: 'Dave', roomCode: CODE }, auth('uid4'), w.d1.deps)
    );
    expectIdentical(
      await submitJoinRequest(w.fs.env, ROOM, { name: '', roomCode: CODE }, auth('uid4'), w.fs.deps),
      await submitJoinRequest(w.d1.env, ROOM, { name: '', roomCode: CODE }, auth('uid4'), w.d1.deps)
    );
    expectIdentical(
      await submitJoinRequest(w.fs.env, ROOM, { name: 'Dave', roomCode: CODE }, null, w.fs.deps),
      await submitJoinRequest(w.d1.env, ROOM, { name: 'Dave', roomCode: CODE }, null, w.d1.deps)
    );
    expect(
      (await submitJoinRequest(w.fs.env, ROOM, { name: 'Dave', roomCode: CODE }, null, w.fs.deps)).status
    ).toBe(401);
    expectIdentical(
      await submitJoinRequest(w.fs.env, ROOM, { name: '' }, auth('uid4'), w.fs.deps),
      await submitJoinRequest(w.d1.env, ROOM, { name: '' }, auth('uid4'), w.d1.deps)
    );
  });
});

// --- client (§7.2) ---------------------------------------------------------------
const realFirebase: Record<string, unknown> = {
  ...(await import('../src/lib/firebase')),
};

const fakeAuth: {
  currentUser: { uid: string; getIdToken: () => Promise<string> } | null;
  authStateReady: () => Promise<void>;
} = {
  currentUser: {
    uid: 'user_1',
    getIdToken: async () => 'test-id-token',
  },
  authStateReady: async () => {},
};

mock.module('../src/lib/firebase', () => ({
  auth: fakeAuth,
  db: {},
}));

const { joinRoomByCode, submitJoinRequest: submitJoinRequestClient, getVisitorSessionForRoom } =
  await import('../src/services/rooms');

afterAll(() => {
  mock.module('../src/lib/firebase', () => realFirebase);
});

// Minimal window.localStorage so visitor sessions are observable in bun.
const lsStore = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => lsStore.get(k) ?? null,
    setItem: (k: string, v: string) => {
      lsStore.set(k, v);
    },
    removeItem: (k: string) => {
      lsStore.delete(k);
    },
  },
};

function mockFetchJson(status: number, payload: Record<string, unknown>) {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (
    url: string,
    init?: RequestInit
  ) => {
    capturedUrl = url;
    capturedInit = init;
    return { ok: status >= 200 && status < 300, status, json: async () => payload };
  }) as unknown as typeof fetch;
  return {
    restore: () => {
      globalThis.fetch = originalFetch;
    },
    captured: () => ({ url: capturedUrl, init: capturedInit }),
  };
}

describe('JOINCODE client — joinRoomByCode vs code-less submitJoinRequest (§7.2)', () => {
  test('1. joinRoomByCode POSTs {roomCode} and saves an approved visitor session', async () => {
    lsStore.clear();
    const m = mockFetchJson(201, {
      ok: true,
      kind: 'joined',
      memberId: 'm9',
      room: { id: 'room_1', name: 'غرفة الاختبار' },
    });
    try {
      const result = await joinRoomByCode('room_1', 'AB12CD34', 'علي');
      expect(m.captured().url).toBe('/api/rooms/room_1/join-requests');
      expect(m.captured().init?.method).toBe('POST');
      const body = JSON.parse(String(m.captured().init?.body)) as Record<string, unknown>;
      expect(body.roomCode).toBe('AB12CD34');
      expect('code' in body).toBe(false);
      expect(body.name).toBe('علي');
      expect(result).toEqual({
        kind: 'joined',
        memberId: 'm9',
        room: { id: 'room_1', name: 'غرفة الاختبار' },
      });
      const session = getVisitorSessionForRoom('room_1');
      expect(session?.status).toBe('approved');
      expect(session?.memberId).toBe('m9');
    } finally {
      m.restore();
    }
  });

  test('2. submitJoinRequest (code-less) POSTs no roomCode and saves a pending session', async () => {
    lsStore.clear();
    const m = mockFetchJson(201, { ok: true, kind: 'pending', requestId: 'req_1' });
    try {
      const result = await submitJoinRequestClient('room_1', 'علي');
      expect(m.captured().url).toBe('/api/rooms/room_1/join-requests');
      const body = JSON.parse(String(m.captured().init?.body)) as Record<string, unknown>;
      expect('roomCode' in body).toBe(false);
      expect('code' in body).toBe(false);
      expect(body.name).toBe('علي');
      expect(result).toEqual({ kind: 'pending', requestId: 'req_1' });
      const session = getVisitorSessionForRoom('room_1');
      expect(session?.status).toBe('pending');
      expect(session?.requestId).toBe('req_1');
    } finally {
      m.restore();
    }
  });

  test('3. joinRoomByCode with a wrong code throws «الرمز غير صحيح» and saves no session', async () => {
    lsStore.clear();
    const m = mockFetchJson(400, { ok: false, error: 'الرمز غير صحيح' });
    try {
      await expect(joinRoomByCode('room_1', '00000000', 'علي')).rejects.toThrow(
        'الرمز غير صحيح'
      );
      expect(getVisitorSessionForRoom('room_1')).toBeNull();
    } finally {
      m.restore();
    }
  });
});
