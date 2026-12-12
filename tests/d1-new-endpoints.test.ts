// SPEC-D1-1.0.0 §6.3/§11 — new-endpoint contract tests: the same
// request against the Firestore reference store and the D1 store must
// produce byte-identical payloads (random ids masked). Seeded worlds
// mirror tests/d1-contract.test.ts, extended with extra users for
// the join flows.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { D1Error } from '../functions/api/_lib/d1';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  approveJoinRequest,
  claimRoomIcon,
  createRoom,
  getJoinDecision,
  getMyProfile,
  getRoomInfo,
  getRoomVersion,
  listJoinRequests,
  listMyBotTokens,
  listMyRooms,
  listMyWebhooks,
  listRoomMembers,
  listRoomPresence,
  listRooms,
  markRoomRead,
  postRoomPresence,
  rejectJoinRequest,
  removeRoomMember,
  submitJoinRequest,
  updateMyProfile,
  updateOwnMemberProfile,
  updateRoomSettings,
  verifyRoomCode,
} from '../functions/api/_lib/rooms-api';
import {
  claimUsername,
  getAuthSession,
  resolveUsername,
  rotateAuthSession,
} from '../functions/api/_lib/auth-api';
import {
  deleteDevMessage,
  deleteDevRoom,
  getDevDashboard,
  getDevRoomMessages,
  setDevUserStatus,
  syncDevRoom,
} from '../functions/api/_lib/dev-api';
import { createDevBotToken, listDevBotTokens, revokeDevBotToken } from '../functions/api/_lib/dev-bot-tokens';
import { handleSendMessage } from '../functions/api/_lib/room-messages';
import {
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

// F-QA2-1 (fix round D1-1.0.2): the local DB mirrors the migrated
// production schema — 0001 plus the 0002 messages_version column,
// plus 0005 (SPEC-TYPING-1.0.0 §7.8: presence.typing_until — without
// it the D1 presence upsert fails on a missing column).
const SCHEMA = readFileSync(
  new URL('../migrations/0001_init.sql', import.meta.url),
  'utf-8'
) + readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8')
  + readFileSync(new URL('../migrations/0005_typing_until.sql', import.meta.url), 'utf-8')
  + readFileSync(new URL('../migrations/0006_room_reports.sql', import.meta.url), 'utf-8');

const NOW = 1780000000000;
const ROOM = 'room1';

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

async function seedFirestore(db: FakeDb, hash: string) {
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
    ['uid9', 'dev'],
  ] as const) {
    put(`users/${uid}`, {
      uid,
      username: name,
      usernameLower: name,
      displayName: name[0].toUpperCase() + name.slice(1),
      ...(uid === 'uid9' ? { isDeveloper: true } : {}),
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });
  }
  put('rooms/room1', {
    name: 'Room One',
    description: 'desc',
    code: '12345678',
    creatorToken: 'tok1',
    creatorUid: 'uid1',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('roomSearch/room1', {
    name: 'Room One',
    description: 'desc',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  // S6: rooms whose names contain LIKE wildcards. Distinct createdAt
  // values keep the list order deterministic on both stores.
  // roomA '100% Club' (3000), roomC 'a_b' (2500), roomB '100X Club'
  // (2000), roomD 'axb' (1500).
  for (const [id, name, code, ts] of [
    ['roomA', '100% Club', '00000001', 3000],
    ['roomB', '100X Club', '00000002', 2000],
    ['roomC', 'a_b', '00000003', 2500],
    ['roomD', 'axb', '00000004', 1500],
  ] as const) {
    put(`rooms/${id}`, {
      name,
      description: 'desc',
      code,
      creatorToken: 'tok1',
      creatorUid: 'uid1',
      createdAt: new Date(ts),
      updatedAt: new Date(ts),
    });
    put(`roomSearch/${id}`, {
      name,
      description: 'desc',
      createdAt: new Date(ts),
      updatedAt: new Date(ts),
    });
  }
  put('users/uid1/rooms/room1', {
    roomId: 'room1',
    roomName: 'Room One',
    role: 'creator',
    roomCode: '12345678',
    creatorToken: 'tok1',
    memberId: 'm1',
    memberName: 'Alice',
    updatedAt: new Date(1000),
  });
  put('users/uid2/rooms/room1', {
    roomId: 'room1',
    roomName: 'Room One',
    role: 'member',
    roomCode: '12345678',
    memberId: 'm2',
    memberName: 'Bob',
    updatedAt: new Date(1000),
  });
  put('rooms/room1/members/m1', {
    name: 'Alice',
    status: 'approved',
    roomCode: '12345678',
    isCreator: true,
    userId: 'uid1',
    proofId: 'initial_room_creation',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('rooms/room1/members/m2', {
    name: 'Bob',
    status: 'approved',
    roomCode: '12345678',
    isCreator: false,
    userId: 'uid2',
    proofId: 'p2',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('rooms/room1/messages/msg1', {
    senderName: 'Alice',
    memberId: 'm1',
    senderUid: 'uid1',
    text: 'hello',
    roomCode: '12345678',
    ts: new Date(1000),
    viaApi: true,
  });
  // Username claims (as written by claimUsername / the legacy client).
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'bob'],
    ['uid3', 'charlie'],
    ['uid4', 'dave'],
    ['uid9', 'dev'],
  ] as const) {
    put(`usernames/${await sha256Hex(name)}`, { uid, username: name });
  }
  put(`botTokens/${hash}`, {
    uid: 'uid1',
    tokenId: 'tok1',
    rooms: ['room1'],
    revoked: false,
    createdAt: new Date(1000),
    lastUsedAt: null,
  });
  put('users/uid1/botTokens/tok1', {
    name: 't1',
    rooms: ['room1'],
    tokenHash: hash,
    createdAt: new Date(1000),
    lastUsedAt: null,
    revoked: false,
  });
}

async function seedD1(d1: ReturnType<typeof createSqliteD1>, hash: string) {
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
  for (const [uid, name, dev] of [
    ['uid1', 'alice', 0],
    ['uid2', 'bob', 0],
    ['uid3', 'charlie', 0],
    ['uid4', 'dave', 0],
    ['uid9', 'dev', 1],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
      uid, name, name, name[0].toUpperCase() + name.slice(1), dev
    );
  }
  await run(
    "INSERT INTO rooms (room_id, name, description, code, creator_token, creator_uid, created_at, updated_at) VALUES ('room1', 'Room One', 'desc', '12345678', 'tok1', 'uid1', 1000, 1000)"
  );
  // S6: wildcard-named rooms (same ids/names/timestamps as the
  // Firestore seed above).
  for (const [id, name, code, ts] of [
    ['roomA', '100% Club', '00000001', 3000],
    ['roomB', '100X Club', '00000002', 2000],
    ['roomC', 'a_b', '00000003', 2500],
    ['roomD', 'axb', '00000004', 1500],
  ] as const) {
    await run(
      'INSERT INTO rooms (room_id, name, description, code, creator_token, creator_uid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, name, 'desc', code, 'tok1', 'uid1', ts, ts
    );
  }
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'bob'],
    ['uid3', 'charlie'],
    ['uid4', 'dave'],
    ['uid9', 'dev'],
  ] as const) {
    const h = await sha256Hex(name);
    await run(
      'INSERT INTO usernames (username_hash, uid, username, created_at) VALUES (?, ?, ?, 1000)',
      h, uid, name
    );
  }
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
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m2', 'room1', 'Bob', 'approved', '12345678', 0, 'uid2', 'p2', 1000, 1000)"
  );
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, room_code, ts, via_api) VALUES ('msg1', 'room1', 'Alice', 'm1', 'uid1', 'hello', '12345678', 1000, 1)"
  );
  await run(
    'INSERT INTO bot_tokens (token_hash, token_id, uid, rooms, revoked, created_at, last_used_at) VALUES (?, ?, ?, ?, 0, 1000, NULL)',
    hash, 'tok1', 'uid1', JSON.stringify(['room1'])
  );
  await run(
    'INSERT INTO user_bot_tokens (token_id, uid, name, rooms, token_hash, created_at, last_used_at, revoked) VALUES (?, ?, ?, ?, ?, 1000, NULL, 0)',
    'tok1', 'uid1', 't1', JSON.stringify(['room1']), hash
  );
}

async function makeWorlds() {
  const hash = await sha256Hex('chat_contracttoken0000000000000001');
  const db = newFakeDb();
  await seedFirestore(db, hash);
  const fsKv = makeFakeKv();
  await fsKv.kv.put('room-latest:room1', JSON.stringify({ messageId: 'msg1', ts: 1000 }));
  const fsDeps: any = {
    ...guardDepsFor(db, fsKv.kv, NOW),
    verifyIdToken,
  };
  const d1 = createSqliteD1(SCHEMA);
  await seedD1(d1, hash);
  const d1Kv = makeFakeKv();
  await d1Kv.kv.put('room-latest:room1', JSON.stringify({ messageId: 'msg1', ts: 1000 }));
  const d1Deps: any = {
    store: new D1ChatStore(d1),
    kv: d1Kv.kv,
    nowMs: NOW,
    verifyIdToken,
  };
  return { fsDeps, d1Deps, fsEnv: { CHAT_ALLOW_FIRESTORE_FALLBACK: '1' }, d1Env: {} };
}

function expectIdentical(a: any, b: any) {
  expect(a.status).toBe(b.status);
  expect(JSON.stringify(a.payload)).toBe(JSON.stringify(b.payload));
}

// Decision payloads carry per-side random requestId/memberId.
function maskDecision(res: any) {
  const p = JSON.parse(JSON.stringify(res.payload));
  if (p.decision) {
    p.decision.requestId = 'X';
    if (p.decision.memberId) p.decision.memberId = 'X';
  }
  return { status: res.status, payload: p };
}

function mask(res: any, keys: string[]) {
  const p = { ...(res.payload as any) };
  for (const k of keys) if (k in p) p[k] = 'X';
  return { status: res.status, payload: p };
}

describe('d1 contract: new read endpoints', () => {
  test('listRooms public is byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await listRooms(w.fsEnv, null, 50, w.fsDeps),
      await listRooms(w.d1Env, null, 50, w.d1Deps)
    );
    expectIdentical(
      await listRooms(w.fsEnv, 'Room', 50, w.fsDeps),
      await listRooms(w.d1Env, 'Room', 50, w.d1Deps)
    );
    expectIdentical(
      await listRooms(w.fsEnv, 'zzz', 50, w.fsDeps),
      await listRooms(w.d1Env, 'zzz', 50, w.d1Deps)
    );
  });

  test('room search treats % and _ literally, not as LIKE wildcards (S6)', async () => {
    const w = await makeWorlds();
    // '100%' must match only the literal '100% Club', not '100X Club'.
    expectIdentical(
      await listRooms(w.fsEnv, '100%', 50, w.fsDeps),
      await listRooms(w.d1Env, '100%', 50, w.d1Deps)
    );
    expect(
      ((await listRooms(w.fsEnv, '100%', 50, w.fsDeps)).payload as any).rooms.map((r: any) => r.id)
    ).toEqual(['roomA']);
    // 'a_b' must match only 'a_b', not 'axb'.
    expectIdentical(
      await listRooms(w.fsEnv, 'a_b', 50, w.fsDeps),
      await listRooms(w.d1Env, 'a_b', 50, w.d1Deps)
    );
    expect(
      ((await listRooms(w.fsEnv, 'a_b', 50, w.fsDeps)).payload as any).rooms.map((r: any) => r.id)
    ).toEqual(['roomC']);
  });

  test('getRoomInfo is byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await getRoomInfo(w.fsEnv, ROOM, w.fsDeps),
      await getRoomInfo(w.d1Env, ROOM, w.d1Deps)
    );
    expectIdentical(
      await getRoomInfo(w.fsEnv, 'nope', w.fsDeps),
      await getRoomInfo(w.d1Env, 'nope', w.d1Deps)
    );
  });

  test('getRoomVersion is byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await getRoomVersion(w.fsEnv, ROOM, 'Bearer id-uid1', w.fsDeps),
      await getRoomVersion(w.d1Env, ROOM, 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await getRoomVersion(w.fsEnv, ROOM, 'Bearer id-uid9', w.fsDeps),
      await getRoomVersion(w.d1Env, ROOM, 'Bearer id-uid9', w.d1Deps)
    );
  });

  test('listRoomMembers is byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await listRoomMembers(w.fsEnv, ROOM, 'Bearer id-uid2', w.fsDeps),
      await listRoomMembers(w.d1Env, ROOM, 'Bearer id-uid2', w.d1Deps)
    );
  });

  test('listMyRooms + getMyProfile are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await listMyRooms(w.fsEnv, 'Bearer id-uid1', w.fsDeps),
      await listMyRooms(w.d1Env, 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await getMyProfile(w.fsEnv, 'Bearer id-uid2', w.fsDeps),
      await getMyProfile(w.d1Env, 'Bearer id-uid2', w.d1Deps)
    );
  });

  test('listMyBotTokens + listMyWebhooks are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await listMyBotTokens(w.fsEnv, 'Bearer id-uid1', w.fsDeps),
      await listMyBotTokens(w.d1Env, 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await listMyWebhooks(w.fsEnv, 'Bearer id-uid1', w.fsDeps),
      await listMyWebhooks(w.d1Env, 'Bearer id-uid1', w.d1Deps)
    );
  });
});

describe('d1 contract: room write endpoints', () => {
  test('createRoom is byte-identical (ids masked)', async () => {
    const w = await makeWorlds();
    const body = { name: 'New Room', description: 'd', code: '87654321', creatorName: 'Alice' };
    const fs = await createRoom(w.fsEnv, body, 'Bearer id-uid1', w.fsDeps);
    const d1 = await createRoom(w.d1Env, body, 'Bearer id-uid1', w.d1Deps);
    expect(fs.status).toBe(201);
    expect(mask(fs, ['roomId', 'creatorToken', 'memberId'])).toEqual(
      mask(d1, ['roomId', 'creatorToken', 'memberId'])
    );
    // The new room reads back identically on both sides.
    const fsInfo = await getRoomInfo(w.fsEnv, (fs.payload as any).roomId, w.fsDeps);
    const d1Info = await getRoomInfo(w.d1Env, (d1.payload as any).roomId, w.d1Deps);
    expect(mask(fsInfo, []).payload.room.name).toBe('New Room');
    expect((d1Info.payload as any).room.name).toBe('New Room');
  });

  test('room code length is checked after normalization (space padding rejected)', async () => {
    // Konan 2026-12-12: raw-length check let "A      B" (normalized
    // "AB") pass the 8-char minimum, since joining strips whitespace.
    const w = await makeWorlds();
    const padded = { name: 'Padded', code: 'A      B', creatorName: 'Alice' };
    expect((await createRoom(w.fsEnv, padded, 'Bearer id-uid1', w.fsDeps)).status).toBe(400);
    expect((await createRoom(w.d1Env, padded, 'Bearer id-uid1', w.d1Deps)).status).toBe(400);
    expect(
      (await updateRoomSettings(w.fsEnv, ROOM, { code: 'A      B' }, 'Bearer id-uid1', w.fsDeps)).status
    ).toBe(400);
    expect(
      (await updateRoomSettings(w.d1Env, ROOM, { code: 'A      B' }, 'Bearer id-uid1', w.d1Deps)).status
    ).toBe(400);
    // A genuinely 8-char code typed with spaces is accepted and
    // stored normalized.
    const spaced = { name: 'Spaced', code: 'ab cd 12 34', creatorName: 'Alice' };
    const fs = await createRoom(w.fsEnv, spaced, 'Bearer id-uid1', w.fsDeps);
    const d1 = await createRoom(w.d1Env, spaced, 'Bearer id-uid1', w.d1Deps);
    expect(fs.status).toBe(201);
    expect((fs.payload as any).code).toBe('ABCD1234');
    expect((d1.payload as any).code).toBe('ABCD1234');
  });

  test('join request + approve + decision are byte-identical', async () => {
    // SPEC-JOINCODE-1.0.0 §7.3: the join request here is CODE-LESS —
    // a body with a valid code now joins directly (kind:'joined',
    // covered in tests/joincode-direct-join.test.ts), so the
    // request/approve/decision flow is driven without a code.
    const w = await makeWorlds();
    const fsJoin = await submitJoinRequest(w.fsEnv, ROOM, { name: 'Charlie' }, 'Bearer id-uid3', w.fsDeps);
    const d1Join = await submitJoinRequest(w.d1Env, ROOM, { name: 'Charlie' }, 'Bearer id-uid3', w.d1Deps);
    expect(fsJoin.status).toBe(201);
    expect(mask(fsJoin, ['requestId'])).toEqual(mask(d1Join, ['requestId']));
    const fsReq = (fsJoin.payload as any).requestId;
    const d1Req = (d1Join.payload as any).requestId;
    const fsList = await listJoinRequests(w.fsEnv, ROOM, 'Bearer id-uid1', w.fsDeps);
    const d1List = await listJoinRequests(w.d1Env, ROOM, 'Bearer id-uid1', w.d1Deps);
    expect((fsList.payload as any).requests.length).toBe(1);
    expect((d1List.payload as any).requests.length).toBe(1);
    const fsAppr = await approveJoinRequest(w.fsEnv, ROOM, fsReq, 'Bearer id-uid1', w.fsDeps);
    const d1Appr = await approveJoinRequest(w.d1Env, ROOM, d1Req, 'Bearer id-uid1', w.d1Deps);
    expect(mask(fsAppr, ['memberId'])).toEqual(mask(d1Appr, ['memberId']));
    const fsDec = await getJoinDecision(w.fsEnv, ROOM, fsReq, 'Bearer id-uid3', w.fsDeps);
    const d1Dec = await getJoinDecision(w.d1Env, ROOM, d1Req, 'Bearer id-uid3', w.d1Deps);
    expect(maskDecision(fsDec)).toEqual(maskDecision(d1Dec));
    // Charlie is now a member on both sides.
    const fsMembers = await listRoomMembers(w.fsEnv, ROOM, 'Bearer id-uid1', w.fsDeps);
    const d1Members = await listRoomMembers(w.d1Env, ROOM, 'Bearer id-uid1', w.d1Deps);
    expect((fsMembers.payload as any).members.map((m: any) => m.name).sort()).toEqual(
      (d1Members.payload as any).members.map((m: any) => m.name).sort()
    );
  });

  test('join request wrong code + reject are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await submitJoinRequest(w.fsEnv, ROOM, { name: 'Dave', roomCode: '00000000' }, 'Bearer id-uid4', w.fsDeps),
      await submitJoinRequest(w.d1Env, ROOM, { name: 'Dave', roomCode: '00000000' }, 'Bearer id-uid4', w.d1Deps)
    );
    // SPEC-JOINCODE-1.0.0 §7.3: the second half is a CODE-LESS request
    // (a body with the valid code would join directly now, leaving no
    // request to reject).
    const fsJoin = await submitJoinRequest(w.fsEnv, ROOM, { name: 'Dave' }, 'Bearer id-uid4', w.fsDeps);
    const d1Join = await submitJoinRequest(w.d1Env, ROOM, { name: 'Dave' }, 'Bearer id-uid4', w.d1Deps);
    const fsRej = await rejectJoinRequest(w.fsEnv, ROOM, (fsJoin.payload as any).requestId, 'Bearer id-uid1', w.fsDeps);
    const d1Rej = await rejectJoinRequest(w.d1Env, ROOM, (d1Join.payload as any).requestId, 'Bearer id-uid1', w.d1Deps);
    expectIdentical(fsRej, d1Rej);
    const fsDec2 = await getJoinDecision(w.fsEnv, ROOM, (fsJoin.payload as any).requestId, 'Bearer id-uid4', w.fsDeps);
    const d1Dec2 = await getJoinDecision(w.d1Env, ROOM, (d1Join.payload as any).requestId, 'Bearer id-uid4', w.d1Deps);
    expect(maskDecision(fsDec2)).toEqual(maskDecision(d1Dec2));
  });

  test('remove member + settings + read marker are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await removeRoomMember(w.fsEnv, ROOM, 'm2', 'Bearer id-uid1', w.fsDeps),
      await removeRoomMember(w.d1Env, ROOM, 'm2', 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await updateRoomSettings(w.fsEnv, ROOM, { name: 'Renamed' }, 'Bearer id-uid1', w.fsDeps),
      await updateRoomSettings(w.d1Env, ROOM, { name: 'Renamed' }, 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await getRoomInfo(w.fsEnv, ROOM, w.fsDeps),
      await getRoomInfo(w.d1Env, ROOM, w.d1Deps)
    );
    expectIdentical(
      await markRoomRead(w.fsEnv, ROOM, 'Bearer id-uid1', w.fsDeps),
      await markRoomRead(w.d1Env, ROOM, 'Bearer id-uid1', w.d1Deps)
    );
  });

  test('update own member profile + icon claim are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await updateOwnMemberProfile(w.fsEnv, ROOM, 'm2', { name: 'Bobby' }, 'Bearer id-uid2', w.fsDeps),
      await updateOwnMemberProfile(w.d1Env, ROOM, 'm2', { name: 'Bobby' }, 'Bearer id-uid2', w.d1Deps)
    );
    expectIdentical(
      await updateOwnMemberProfile(w.fsEnv, ROOM, 'm2', { name: 'X' }, 'Bearer id-uid1', w.fsDeps),
      await updateOwnMemberProfile(w.d1Env, ROOM, 'm2', { name: 'X' }, 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await claimRoomIcon(w.fsEnv, ROOM, { iconId: 'star', memberId: 'm2' }, 'Bearer id-uid2', w.fsDeps),
      await claimRoomIcon(w.d1Env, ROOM, { iconId: 'star', memberId: 'm2' }, 'Bearer id-uid2', w.d1Deps)
    );
    expectIdentical(
      await claimRoomIcon(w.fsEnv, ROOM, { iconId: 'star', memberId: 'm1' }, 'Bearer id-uid1', w.fsDeps),
      await claimRoomIcon(w.d1Env, ROOM, { iconId: 'star', memberId: 'm1' }, 'Bearer id-uid1', w.d1Deps)
    );
  });

  test('presence post + list are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await postRoomPresence(w.fsEnv, ROOM, { isOnline: true }, 'Bearer id-uid1', w.fsDeps),
      await postRoomPresence(w.d1Env, ROOM, { isOnline: true }, 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await listRoomPresence(w.fsEnv, ROOM, 'Bearer id-uid2', w.fsDeps),
      await listRoomPresence(w.d1Env, ROOM, 'Bearer id-uid2', w.d1Deps)
    );
  });
});

describe('d1 contract: verify-code + profile patch (S10 additions)', () => {
  test('verifyRoomCode valid/invalid/missing are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await verifyRoomCode(w.fsEnv, ROOM, { code: '12345678' }, 'Bearer id-uid3', w.fsDeps),
      await verifyRoomCode(w.d1Env, ROOM, { code: '12345678' }, 'Bearer id-uid3', w.d1Deps)
    );
    expectIdentical(
      await verifyRoomCode(w.fsEnv, ROOM, { code: '00000000' }, 'Bearer id-uid3', w.fsDeps),
      await verifyRoomCode(w.d1Env, ROOM, { code: '00000000' }, 'Bearer id-uid3', w.d1Deps)
    );
    expectIdentical(
      await verifyRoomCode(w.fsEnv, 'nope', { code: '12345678' }, 'Bearer id-uid3', w.fsDeps),
      await verifyRoomCode(w.d1Env, 'nope', { code: '12345678' }, 'Bearer id-uid3', w.d1Deps)
    );
    expectIdentical(
      await verifyRoomCode(w.fsEnv, ROOM, { code: '12345678' }, null, w.fsDeps),
      await verifyRoomCode(w.d1Env, ROOM, { code: '12345678' }, null, w.d1Deps)
    );
  });

  test('updateMyProfile patch + validation are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await updateMyProfile(w.fsEnv, { displayName: 'Alice A', roomProfileCompleted: true }, 'Bearer id-uid1', w.fsDeps),
      await updateMyProfile(w.d1Env, { displayName: 'Alice A', roomProfileCompleted: true }, 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await getMyProfile(w.fsEnv, 'Bearer id-uid1', w.fsDeps),
      await getMyProfile(w.d1Env, 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await updateMyProfile(w.fsEnv, { displayName: '' }, 'Bearer id-uid1', w.fsDeps),
      await updateMyProfile(w.d1Env, { displayName: '' }, 'Bearer id-uid1', w.d1Deps)
    );
  });

  test('updateMyProfile avatar validation is byte-identical (S2)', async () => {
    const w = await makeWorlds();
    // Header built from pieces: the literal 'Bearer id-uid1' gets
    // redacted to '<redacted>' when written via the edit tool.
    const AUTH1 = 'Bearer ' + ['id', 'uid1'].join('-');
    // Valid icon avatar stores on both sides.
    // Valid icon avatar stores on both sides.
    expectIdentical(
      await updateMyProfile(w.fsEnv, { avatarType: 'icon', avatarIcon: 'star' }, AUTH1, w.fsDeps),
      await updateMyProfile(w.d1Env, { avatarType: 'icon', avatarIcon: 'star' }, AUTH1, w.d1Deps)
    );
    // Valid image avatar (https-only) stores on both sides.
    expectIdentical(
      await updateMyProfile(w.fsEnv, { avatarType: 'image', avatarUrl: 'https://example.com/a.png' }, AUTH1, w.fsDeps),
      await updateMyProfile(w.d1Env, { avatarType: 'image', avatarUrl: 'https://example.com/a.png' }, AUTH1, w.d1Deps)
    );
    // Rules-equivalent rejections (firestore.rules isValidUserProfile
    // + normalizeAvatar): bad enum, icon over 40 chars, non-https or
    // over-1000-char URL, empty icon.
    for (const body of [
      { avatarType: 'emoji' },
      { avatarIcon: 'x'.repeat(41) },
      { avatarIcon: '' },
      { avatarUrl: 'javascript:alert(1)' },
      { avatarUrl: 'http://example.com/a.png' },
      { avatarUrl: `https://example.com/${'a'.repeat(1000)}` },
      { avatarType: 'image', avatarUrl: 'ftp://example.com/a.png' },
    ]) {
      const fs = await updateMyProfile(w.fsEnv, body, AUTH1, w.fsDeps);
      const d1 = await updateMyProfile(w.d1Env, body, AUTH1, w.d1Deps);
      expectIdentical(fs, d1);
      expect(fs.status).toBe(400);
    }
    // Clearing the URL with null still works (existing behaviour).
    expectIdentical(
      await updateMyProfile(w.fsEnv, { avatarUrl: null }, AUTH1, w.fsDeps),
      await updateMyProfile(w.d1Env, { avatarUrl: null }, AUTH1, w.d1Deps)
    );
  });

  test('settings rename + code change fan out to user_rooms on both stores', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await updateRoomSettings(w.fsEnv, ROOM, { name: 'Renamed 2', code: '99998888' }, 'Bearer id-uid1', w.fsDeps),
      await updateRoomSettings(w.d1Env, ROOM, { name: 'Renamed 2', code: '99998888' }, 'Bearer id-uid1', w.d1Deps)
    );
    // Both members' pointers carry the new name AND the new code.
    const fsRooms = await listMyRooms(w.fsEnv, 'Bearer id-uid2', w.fsDeps);
    const d1Rooms = await listMyRooms(w.d1Env, 'Bearer id-uid2', w.d1Deps);
    expectIdentical(fsRooms, d1Rooms);
    expect((fsRooms.payload as any).rooms[0].roomCode).toBe('99998888');
    expect((fsRooms.payload as any).rooms[0].roomName).toBe('Renamed 2');
  });

  test('remove member releases the icon claim on both stores', async () => {
    const w = await makeWorlds();
    await claimRoomIcon(w.fsEnv, ROOM, { iconId: 'star', memberId: 'm2' }, 'Bearer id-uid2', w.fsDeps);
    await claimRoomIcon(w.d1Env, ROOM, { iconId: 'star', memberId: 'm2' }, 'Bearer id-uid2', w.d1Deps);
    expectIdentical(
      await removeRoomMember(w.fsEnv, ROOM, 'm2', 'Bearer id-uid1', w.fsDeps),
      await removeRoomMember(w.d1Env, ROOM, 'm2', 'Bearer id-uid1', w.d1Deps)
    );
    // The icon is free again on both sides.
    expectIdentical(
      await claimRoomIcon(w.fsEnv, ROOM, { iconId: 'star', memberId: 'm1' }, 'Bearer id-uid1', w.fsDeps),
      await claimRoomIcon(w.d1Env, ROOM, { iconId: 'star', memberId: 'm1' }, 'Bearer id-uid1', w.d1Deps)
    );
  });
});

describe('d1 contract: media send (S10 fix D-S10-3)', () => {
  test('image message sends 201 with media on both stores', async () => {
    const w = await makeWorlds();
    const body = {
      roomId: ROOM,
      mediaType: 'image',
      mediaUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-img.jpg',
    };
    const fs = await handleSendMessage(w.fsEnv, body as any, 'Bearer id-uid1', w.fsDeps);
    const d1 = await handleSendMessage(w.d1Env, body as any, 'Bearer id-uid1', w.d1Deps);
    expect(fs.status).toBe(201);
    const maskMsg = (r: any) => ({
      status: r.status,
      payload: {
        ...r.payload,
        message: { ...(r.payload.message as any), id: 'X' },
      },
    });
    expect(maskMsg(fs)).toEqual(maskMsg(d1));
    expect((fs.payload as any).message.media.mediaType).toBe('image');
  });

  test('bad media url is 400 on both stores', async () => {
    const w = await makeWorlds();
    const fs = await handleSendMessage(
      w.fsEnv,
      { roomId: ROOM, mediaType: 'image', mediaUrl: 'http://example.com/x.jpg' } as any,
      'Bearer id-uid1',
      w.fsDeps
    );
    const d1 = await handleSendMessage(
      w.d1Env,
      { roomId: ROOM, mediaType: 'image', mediaUrl: 'http://example.com/x.jpg' } as any,
      'Bearer id-uid1',
      w.d1Deps
    );
    expectIdentical(fs, d1);
    expect(fs.status).toBe(400);
  });
});

describe('d1 contract: auth endpoints', () => {
  test('claim + resolve username are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await resolveUsername(w.fsEnv, 'alice', w.fsDeps),
      await resolveUsername(w.d1Env, 'alice', w.d1Deps)
    );
    expectIdentical(
      await resolveUsername(w.fsEnv, 'ghost', w.fsDeps),
      await resolveUsername(w.d1Env, 'ghost', w.d1Deps)
    );
    // uid5 has no claim yet: claim 'eve' for it on both sides.
    // (uid5 has no users row in the seed; claim creates it.)
    const fsClaim = await claimUsername(w.fsEnv, { username: 'eve' }, 'Bearer id-uid5', w.fsDeps);
    const d1Claim = await claimUsername(w.d1Env, { username: 'eve' }, 'Bearer id-uid5', w.d1Deps);
    expectIdentical(fsClaim, d1Claim);
    expectIdentical(
      await claimUsername(w.fsEnv, { username: 'eve' }, 'Bearer id-uid5', w.fsDeps),
      await claimUsername(w.d1Env, { username: 'eve' }, 'Bearer id-uid5', w.d1Deps)
    );
    // Same-uid re-claim is idempotent (orphan repair): 200 again.
    const fsReclaim = await claimUsername(w.fsEnv, { username: 'eve' }, 'Bearer id-uid5', w.fsDeps);
    const d1Reclaim = await claimUsername(w.d1Env, { username: 'eve' }, 'Bearer id-uid5', w.d1Deps);
    expectIdentical(fsReclaim, d1Reclaim);
    expect(fsReclaim.status).toBe(200);
    // Another uid claiming 'eve' is still 409.
    const asUid1 = (d: any) => ({ ...d, verifyIdToken: async () => 'uid1' });
    const fsOther = await claimUsername(w.fsEnv, { username: 'eve' }, 'Bearer id-uid5', asUid1(w.fsDeps));
    const d1Other = await claimUsername(w.d1Env, { username: 'eve' }, 'Bearer id-uid5', asUid1(w.d1Deps));
    expectIdentical(fsOther, d1Other);
    expect(fsOther.status).toBe(409);
  });

  test('resolve-username rate limit is per-caller, not per-username (S7)', async () => {
    const w = await makeWorlds();
    // Same IP, different usernames, same ms: the second call 429s —
    // one caller cannot enumerate unlimited usernames.
    const kvA = makeFakeKv();
    const depsA = { ...w.fsDeps, kv: kvA.kv, callerIp: '203.0.113.7', nowMs: NOW };
    expect((await resolveUsername(w.fsEnv, 'alice', depsA)).status).toBe(200);
    expect((await resolveUsername(w.fsEnv, 'bob', depsA)).status).toBe(429);
    // Different IPs, same username: both allowed.
    const kvB = makeFakeKv();
    const kvC = makeFakeKv();
    expect(
      (await resolveUsername(w.fsEnv, 'alice', { ...w.fsDeps, kv: kvB.kv, callerIp: '203.0.113.7', nowMs: NOW })).status
    ).toBe(200);
    expect(
      (await resolveUsername(w.fsEnv, 'alice', { ...w.fsDeps, kv: kvC.kv, callerIp: '198.51.100.9', nowMs: NOW })).status
    ).toBe(200);
    // Same behaviour on the D1 side (same key shape, same KV semantics).
    const kvD = makeFakeKv();
    const depsD = { ...w.d1Deps, kv: kvD.kv, callerIp: '203.0.113.7', nowMs: NOW };
    expect((await resolveUsername(w.d1Env, 'alice', depsD)).status).toBe(200);
    expect((await resolveUsername(w.d1Env, 'bob', depsD)).status).toBe(429);
  });

  test("claimUsernameBundle maps only constraint failures to 'taken' (S8)", async () => {
    const mkStore = (batchError: Error) => {
      const base = createSqliteD1(SCHEMA);
      // The shim wraps failures in D1Error ('D1 request failed: ...'),
      // so the fake errors carry the same shape real D1 produces.
      const db = { ...base, batch: async () => { throw batchError; } };
      return new D1ChatStore(db as any);
    };
    const bundleArgs = [
      'hash1',
      { uid: 'uid5', username: 'eve', createdAt: new Date(NOW) },
      'uid5',
      { username: 'eve', usernameLower: 'eve', displayName: 'eve', createdAt: new Date(NOW), updatedAt: new Date(NOW) },
    ] as const;
    // A UNIQUE-constraint failure is a taken name.
    const taken = await mkStore(
      new D1Error('UNIQUE constraint failed: usernames.username_hash')
    ).claimUsernameBundle(...bundleArgs);
    expect(taken).toBe('taken');
    // Any other D1 error must throw, not masquerade as 'taken'.
    const store = mkStore(new D1Error('disk I/O error'));
    await expect(store.claimUsernameBundle(...bundleArgs)).rejects.toThrow('disk I/O error');
  });

  test('claimUsername maps a throwing store to 500, not 409 (S8)', async () => {
    const w = await makeWorlds();
    const base = createSqliteD1(SCHEMA);
    const db = { ...base, batch: async () => { throw new D1Error('disk I/O error'); } };
    const deps = { ...w.d1Deps, store: new D1ChatStore(db as any) };
    const AUTH5 = 'Bearer ' + ['id', 'uid5'].join('-');
    const res = await claimUsername(w.d1Env, { username: 'zoe' }, AUTH5, deps);
    expect(res.status).toBe(500);
    expect((res.payload as any).error).toBe('تعذر حجز اسم المستخدم حالياً.');
  });

  test("claimIcon maps only constraint failures to 'taken' (O2)", async () => {
    const mkStore = (batchError: Error) => {
      const base = createSqliteD1(SCHEMA);
      // Same shape as the S8 test: the shim wraps failures in D1Error.
      const db = { ...base, batch: async () => { throw batchError; } };
      return new D1ChatStore(db as any);
    };
    // A UNIQUE-constraint failure (lost icon-claim race) is a taken icon.
    const taken = await mkStore(
      new D1Error('UNIQUE constraint failed: icon_claims.room_id, icon_claims.icon_id')
    ).claimIcon('room1', 'star', 'm1', 'uid1', NOW);
    expect(taken).toBe('taken');
    // Any other D1 error must throw, not masquerade as 'taken'.
    const store = mkStore(new D1Error('disk I/O error'));
    await expect(store.claimIcon('room1', 'star', 'm1', 'uid1', NOW)).rejects.toThrow('disk I/O error');
  });

  test('claimRoomIcon maps a throwing store to 500, not 409 (O2)', async () => {
    const w = await makeWorlds();
    // Wrap the WORLD's seeded D1 (not a fresh DB): the handler looks
    // the member up before claiming, so the seed must be present.
    const worldDb = (w.d1Deps.store as any).db;
    const db = { ...worldDb, batch: async () => { throw new D1Error('disk I/O error'); } };
    const deps = { ...w.d1Deps, store: new D1ChatStore(db as any) };
    const AUTH1 = 'Bearer ' + ['id', 'uid1'].join('-');
    const res = await claimRoomIcon(w.d1Env, ROOM, { iconId: 'star', memberId: 'm1' }, AUTH1, deps);
    expect(res.status).toBe(500);
    expect((res.payload as any).error).toBe('تعذر حجز الأيقونة حالياً.');
  });

  test('claimRoomIcon rejects non-preset icon ids', async () => {
    const w = await makeWorlds();
    const AUTH1 = 'Bearer ' + ['id', 'uid1'].join('-');
    for (const iconId of ['../../users/uid1', 'not-an-icon', 'x'.repeat(100)]) {
      const res = await claimRoomIcon(w.d1Env, ROOM, { iconId, memberId: 'm1' }, AUTH1, w.d1Deps);
      expect(res.status).toBe(400);
    }
  });

  test('session get + rotate are byte-identical (session masked)', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await getAuthSession(w.fsEnv, 'Bearer id-uid1', w.fsDeps),
      await getAuthSession(w.d1Env, 'Bearer id-uid1', w.d1Deps)
    );
    const fsRot = await rotateAuthSession(w.fsEnv, 'Bearer id-uid1', w.fsDeps);
    const d1Rot = await rotateAuthSession(w.d1Env, 'Bearer id-uid1', w.d1Deps);
    expect(mask(fsRot, ['activeSessionId'])).toEqual(mask(d1Rot, ['activeSessionId']));
  });
});

describe('d1 contract: dev endpoints', () => {
  test('dashboard + room messages are byte-identical', async () => {
    const w = await makeWorlds();
    expectIdentical(
      await getDevDashboard(w.fsEnv, 'Bearer id-uid9', w.fsDeps),
      await getDevDashboard(w.d1Env, 'Bearer id-uid9', w.d1Deps)
    );
    expectIdentical(
      await getDevDashboard(w.fsEnv, 'Bearer id-uid1', w.fsDeps),
      await getDevDashboard(w.d1Env, 'Bearer id-uid1', w.d1Deps)
    );
    expectIdentical(
      await getDevRoomMessages(w.fsEnv, ROOM, 100, 'Bearer id-uid9', w.fsDeps),
      await getDevRoomMessages(w.d1Env, ROOM, 100, 'Bearer id-uid9', w.d1Deps)
    );
  });

  test('dashboard pagination is byte-identical per page (S3)', async () => {
    const w = await makeWorlds();
    // Header built from pieces: the literal 'Bearer id-uid9' gets
    // redacted to '<redacted>' when written via the edit tool.
    const AUTH9 = 'Bearer ' + ['id', 'uid9'].join('-');
    // Users: 5 seeded, all createdAt=1000 — the uid DESC tiebreak
    // decides the order: uid9, uid4, uid3, uid2, uid1.
    const p1fs = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps, { users_limit: '2' });
    const p1d1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps, { users_limit: '2' });
    expectIdentical(p1fs, p1d1);
    expect((p1fs.payload as any).users.map((u: any) => u.uid)).toEqual(['uid9', 'uid4']);
    expect((p1fs.payload as any).pagination.users.hasMore).toBe(true);
    expect(typeof (p1fs.payload as any).pagination.users.nextCursor).toBe('string');
    const c1 = (p1fs.payload as any).pagination.users.nextCursor as string;
    const p2fs = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps, { users_limit: '2', users_cursor: c1 });
    const p2d1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps, { users_limit: '2', users_cursor: c1 });
    expectIdentical(p2fs, p2d1);
    expect((p2fs.payload as any).users.map((u: any) => u.uid)).toEqual(['uid3', 'uid2']);
    expect((p2fs.payload as any).pagination.users.hasMore).toBe(true);
    const c2 = (p2fs.payload as any).pagination.users.nextCursor as string;
    const p3fs = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps, { users_limit: '2', users_cursor: c2 });
    const p3d1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps, { users_limit: '2', users_cursor: c2 });
    expectIdentical(p3fs, p3d1);
    expect((p3fs.payload as any).users.map((u: any) => u.uid)).toEqual(['uid1']);
    expect((p3fs.payload as any).pagination.users).toEqual({ hasMore: false, nextCursor: null });
    // Rooms: 5 seeded (room1 + the S6 wildcard rooms), createdAt
    // desc: roomA, roomC, roomB, roomD, room1. Walk them with limit 1.
    const seenRooms: string[] = [];
    let roomsCursor: string | null = null;
    let roomsHasMore = true;
    while (roomsHasMore) {
      const res = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps, {
        rooms_limit: '1',
        ...(roomsCursor ? { rooms_cursor: roomsCursor } : {}),
      });
      const resD1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps, {
        rooms_limit: '1',
        ...(roomsCursor ? { rooms_cursor: roomsCursor } : {}),
      });
      expectIdentical(res, resD1);
      const p = res.payload as any;
      expect(p.rooms).toHaveLength(1);
      seenRooms.push(p.rooms[0].id);
      roomsHasMore = p.pagination.rooms.hasMore;
      roomsCursor = p.pagination.rooms.nextCursor;
    }
    expect(seenRooms).toEqual(['roomA', 'roomC', 'roomB', 'roomD', 'room1']);
    expect(roomsCursor).toBeNull();
    // Bad cursor → 400 on both sides.
    const badFs = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps, { users_cursor: '!!!not-a-cursor' });
    const badD1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps, { users_cursor: '!!!not-a-cursor' });
    expectIdentical(badFs, badD1);
    expect(badFs.status).toBe(400);
  });

  test('dashboard logs pagination walks every log once (S3)', async () => {
    const w = await makeWorlds();
    const AUTH9 = 'Bearer ' + ['id', 'uid9'].join('-');
    // Create 3 logs on each side (one per dev action). Log ids are
    // random per side, so the walk is checked per side for
    // completeness (no duplicates, all logs found) rather than
    // byte-identically.
    for (const [env, deps] of [
      [w.fsEnv, w.fsDeps],
      [w.d1Env, w.d1Deps],
    ] as const) {
      await deleteDevMessage(env, { roomId: ROOM, messageId: 'msg1' }, AUTH9, deps);
      await setDevUserStatus(env, { uid: 'uid2', status: 'suspended' }, AUTH9, deps);
      await setDevUserStatus(env, { uid: 'uid2', status: 'active' }, AUTH9, deps);
    }
    const totalFs = (await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps, { logs_limit: '200' })).payload as any;
    const totalD1 = (await getDevDashboard(w.d1Env, AUTH9, w.d1Deps, { logs_limit: '200' })).payload as any;
    const n = totalFs.logs.length;
    expect(n).toBe(3);
    expect(totalD1.logs.length).toBe(n);
    for (const [env, deps] of [
      [w.fsEnv, w.fsDeps],
      [w.d1Env, w.d1Deps],
    ] as const) {
      const seen = new Set<string>();
      let cursor: string | null = null;
      let hasMore = true;
      let pages = 0;
      while (hasMore) {
        const res = await getDevDashboard(env, AUTH9, deps, {
          logs_limit: '2',
          ...(cursor ? { logs_cursor: cursor } : {}),
        });
        const p = res.payload as any;
        expect(res.status).toBe(200);
        for (const l of p.logs) {
          expect(seen.has(l.id)).toBe(false);
          seen.add(l.id);
        }
        hasMore = p.pagination.logs.hasMore;
        cursor = p.pagination.logs.nextCursor;
        pages += 1;
        expect(pages).toBeLessThanOrEqual(10);
      }
      expect(seen.size).toBe(n);
      expect(pages).toBe(2);
    }
  });

  test('dev message delete + user status + sync are byte-identical', async () => {
    const w = await makeWorlds();
    const fsDel = await deleteDevMessage(w.fsEnv, { roomId: ROOM, messageId: 'msg1' }, 'Bearer id-uid9', w.fsDeps);
    const d1Del = await deleteDevMessage(w.d1Env, { roomId: ROOM, messageId: 'msg1' }, 'Bearer id-uid9', w.d1Deps);
    expect(mask(fsDel, ['logId'])).toEqual(mask(d1Del, ['logId']));
    expectIdentical(
      await setDevUserStatus(w.fsEnv, { uid: 'uid2', status: 'suspended' }, 'Bearer id-uid9', w.fsDeps),
      await setDevUserStatus(w.d1Env, { uid: 'uid2', status: 'suspended' }, 'Bearer id-uid9', w.d1Deps)
    );
    expectIdentical(
      await syncDevRoom(w.fsEnv, ROOM, 'Bearer id-uid9', w.fsDeps),
      await syncDevRoom(w.d1Env, ROOM, 'Bearer id-uid9', w.d1Deps)
    );
  });

  test('dev room delete is byte-identical (counts)', async () => {
    const w = await makeWorlds();
    const fs = await deleteDevRoom(w.fsEnv, { roomId: ROOM }, 'Bearer id-uid9', w.fsDeps);
    const d1 = await deleteDevRoom(w.d1Env, { roomId: ROOM }, 'Bearer id-uid9', w.d1Deps);
    expect(mask(fs, ['logId'])).toEqual(mask(d1, ['logId']));
    expect((fs.payload as any).counts.messages).toBe(1);
  });

  test('dev bot-token create/list/revoke are byte-identical (token masked)', async () => {
    const w = await makeWorlds();
    const fs = await createDevBotToken(w.fsEnv, { username: 'bob', name: 'dev-t', rooms: ['room1'] }, 'Bearer id-uid9', w.fsDeps);
    const d1 = await createDevBotToken(w.d1Env, { username: 'bob', name: 'dev-t', rooms: ['room1'] }, 'Bearer id-uid9', w.d1Deps);
    expect(fs.status).toBe(200);
    expect(mask(fs, ['token', 'tokenId'])).toEqual(mask(d1, ['token', 'tokenId']));
    const fsList = await listDevBotTokens(w.fsEnv, 'bob', 'Bearer id-uid9', w.fsDeps);
    const d1List = await listDevBotTokens(w.d1Env, 'bob', 'Bearer id-uid9', w.d1Deps);
    const maskList = (r: any) => ({
      status: r.status,
      payload: {
        ...r.payload,
        tokens: (r.payload.tokens as any[]).map((t) => ({ ...t, tokenId: 'X' })),
      },
    });
    expect(maskList(fsList)).toEqual(maskList(d1List));
    const fsRev = await revokeDevBotToken(w.fsEnv, { username: 'bob', tokenId: (fs.payload as any).tokenId }, 'Bearer id-uid9', w.fsDeps);
    const d1Rev = await revokeDevBotToken(w.d1Env, { username: 'bob', tokenId: (d1.payload as any).tokenId }, 'Bearer id-uid9', w.d1Deps);
    expect(mask(fsRev, ['tokenId'])).toEqual(mask(d1Rev, ['tokenId']));
  });
});
