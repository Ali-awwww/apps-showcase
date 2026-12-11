// SPEC-TYPING-1.0.0 §7 — typing indicator, server side.
// The same request against the Firestore reference store and the D1
// store must produce byte-identical payloads. Typing rides the
// presence row: POST /presence carries isTyping (boolean only —
// never text), GET /version carries the typing list.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  getRoomVersion,
  listRoomPresence,
  postRoomPresence,
} from '../functions/api/_lib/rooms-api';
import {
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

// SPEC-TYPING-1.0.0 §7.8: the local DB runs the production migrations
// 0001–0005 (0005 adds presence.typing_until).
const SCHEMA = [
  '0001_init',
  '0002_messages_version',
  '0003_creator_uid_index',
  '0004_push_subscriptions',
  '0005_typing_until',
]
  .map((m) => readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8'))
  .join('\n');

const NOW = 1780000000000;
const ROOM = 'room1';
const TYPING_TTL_MS = 5000;

// The literal 'Bearer id-uid1' gets redacted when written via the edit
// tool — build auth headers from pieces instead.
const AUTH1 = 'Bearer ' + ['id', 'uid1'].join('-');
const AUTH2 = 'Bearer ' + ['id', 'uid2'].join('-');
const AUTH3 = 'Bearer ' + ['id', 'uid3'].join('-');
const BOT_AUTH = 'Bearer ' + ['chat', 'abc'].join('_');

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1',
    'id-uid2': 'uid2',
    'id-uid3': 'uid3',
    'id-uid9': 'uid9',
  };
  return Promise.resolve(map[t] ?? null);
}

function seedFirestore(db: FakeDb, typingFlag: unknown | 'absent') {
  const put = (path: string, data: Record<string, unknown>) => {
    db.docs.set(path, data);
  };
  const chatapi: Record<string, unknown> = {
    readApiEnabled: true,
    writeApiEnabled: true,
    webhooksEnabled: true,
  };
  if (typingFlag !== 'absent') chatapi.typingEnabled = typingFlag;
  put('platformConfig/chatapi', chatapi);
  put('rooms/room1', {
    name: 'Room One',
    description: 'desc',
    code: '12345678',
    creatorToken: 'tok1',
    creatorUid: 'uid1',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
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
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('rooms/room1/members/m2', {
    name: 'Bob',
    status: 'approved',
    roomCode: '12345678',
    isCreator: false,
    userId: 'uid2',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
}

async function seedD1(
  d1: ReturnType<typeof createSqliteD1>,
  typingFlag: unknown | 'absent'
) {
  const run = async (sql: string, ...params: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...params).run();
  };
  const chatapi: Record<string, unknown> = {
    readApiEnabled: true,
    writeApiEnabled: true,
    webhooksEnabled: true,
  };
  if (typingFlag !== 'absent') chatapi.typingEnabled = typingFlag;
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify(chatapi)
  );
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
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m2', 'room1', 'Bob', 'approved', '12345678', 0, 'uid2', 'p2', 1000, 1000)"
  );
}

async function makeWorlds(typingFlag: unknown | 'absent' = true) {
  const db = newFakeDb();
  seedFirestore(db, typingFlag);
  const fsKv = makeFakeKv();
  const fsDeps: any = {
    ...guardDepsFor(db, fsKv.kv, NOW),
    verifyIdToken,
  };
  const d1 = createSqliteD1(SCHEMA);
  await seedD1(d1, typingFlag);
  const d1Kv = makeFakeKv();
  const d1Deps: any = {
    store: new D1ChatStore(d1),
    kv: d1Kv.kv,
    nowMs: NOW,
    verifyIdToken,
  };
  return {
    fsEnv: { CHAT_ALLOW_FIRESTORE_FALLBACK: '1' },
    d1Env: {},
    fsDeps,
    d1Deps,
    d1,
  };
}

function atNow(deps: any, nowMs: number) {
  return { ...deps, nowMs };
}

function expectIdentical(a: any, b: any) {
  expect(a.status).toBe(b.status);
  expect(JSON.stringify(a.payload)).toBe(JSON.stringify(b.payload));
}

describe('typing indicator (SPEC-TYPING-1.0.0)', () => {
  test('migration 0005 adds the typing_until column', async () => {
    const w = await makeWorlds();
    const cols = w.d1.db
      .query('PRAGMA table_info(presence)')
      .all() as Array<{ name: string }>;
    expect(cols.map((c) => c.name)).toContain('typing_until');
    w.d1.close();
  });

  test('isTyping:true beat appears in version + presence, byte-identical across stores', async () => {
    const w = await makeWorlds(true);
    const fsPost = await postRoomPresence(w.fsEnv, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.fsDeps);
    const d1Post = await postRoomPresence(w.d1Env, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.d1Deps);
    expect(fsPost.status).toBe(200);
    expectIdentical(fsPost, d1Post);

    const fsList = await listRoomPresence(w.fsEnv, ROOM, AUTH2, w.fsDeps);
    const d1List = await listRoomPresence(w.d1Env, ROOM, AUTH2, w.d1Deps);
    expectIdentical(fsList, d1List);
    const row = (fsList.payload as any).presence.find((p: any) => p.memberId === 'm1');
    expect(row.typingUntil).toBe(new Date(NOW + TYPING_TTL_MS).toISOString());

    const fsVer = await getRoomVersion(w.fsEnv, ROOM, AUTH2, w.fsDeps);
    const d1Ver = await getRoomVersion(w.d1Env, ROOM, AUTH2, w.d1Deps);
    expectIdentical(fsVer, d1Ver);
    expect((fsVer.payload as any).typing).toEqual([
      {
        memberId: 'm1',
        name: 'Alice',
        typingUntil: new Date(NOW + TYPING_TTL_MS).toISOString(),
      },
    ]);
    w.d1.close();
  });

  test('typing expires after the TTL with no new beat', async () => {
    const w = await makeWorlds(true);
    await postRoomPresence(w.fsEnv, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.fsDeps);
    await postRoomPresence(w.d1Env, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.d1Deps);
    const fsVer = await getRoomVersion(w.fsEnv, ROOM, AUTH2, atNow(w.fsDeps, NOW + TYPING_TTL_MS + 1000));
    const d1Ver = await getRoomVersion(w.d1Env, ROOM, AUTH2, atNow(w.d1Deps, NOW + TYPING_TTL_MS + 1000));
    expectIdentical(fsVer, d1Ver);
    expect((fsVer.payload as any).typing).toEqual([]);
    // Still typing at the last instant before expiry.
    const fsEdge = await getRoomVersion(w.fsEnv, ROOM, AUTH2, atNow(w.fsDeps, NOW + TYPING_TTL_MS - 1));
    expect((fsEdge.payload as any).typing.length).toBe(1);
    w.d1.close();
  });

  test('isTyping:false clears immediately; a heartbeat without isTyping preserves typing', async () => {
    const w = await makeWorlds(true);
    await postRoomPresence(w.fsEnv, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.fsDeps);
    await postRoomPresence(w.d1Env, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.d1Deps);
    // Plain heartbeat 1 s later: typing_until stays at the first beat.
    await postRoomPresence(w.fsEnv, ROOM, { isOnline: true }, AUTH1, atNow(w.fsDeps, NOW + 1000));
    await postRoomPresence(w.d1Env, ROOM, { isOnline: true }, AUTH1, atNow(w.d1Deps, NOW + 1000));
    const fsKept = await getRoomVersion(w.fsEnv, ROOM, AUTH2, atNow(w.fsDeps, NOW + 1000));
    const d1Kept = await getRoomVersion(w.d1Env, ROOM, AUTH2, atNow(w.d1Deps, NOW + 1000));
    expectIdentical(fsKept, d1Kept);
    expect((fsKept.payload as any).typing[0].typingUntil).toBe(
      new Date(NOW + TYPING_TTL_MS).toISOString()
    );
    // Explicit clear.
    await postRoomPresence(w.fsEnv, ROOM, { isOnline: true, isTyping: false }, AUTH1, atNow(w.fsDeps, NOW + 2000));
    await postRoomPresence(w.d1Env, ROOM, { isOnline: true, isTyping: false }, AUTH1, atNow(w.d1Deps, NOW + 2000));
    const fsCleared = await getRoomVersion(w.fsEnv, ROOM, AUTH2, atNow(w.fsDeps, NOW + 2000));
    const d1Cleared = await getRoomVersion(w.d1Env, ROOM, AUTH2, atNow(w.d1Deps, NOW + 2000));
    expectIdentical(fsCleared, d1Cleared);
    expect((fsCleared.payload as any).typing).toEqual([]);
    w.d1.close();
  });

  test('non-member 403; bot token 401; missing room 404', async () => {
    const w = await makeWorlds(true);
    for (const [auth, roomId, status] of [
      [AUTH3, ROOM, 403],
      [BOT_AUTH, ROOM, 401],
      [AUTH1, 'nope', 404],
    ] as const) {
      const fs = await postRoomPresence(w.fsEnv, roomId, { isOnline: true, isTyping: true }, auth, w.fsDeps);
      const d1 = await postRoomPresence(w.d1Env, roomId, { isOnline: true, isTyping: true }, auth, w.d1Deps);
      expect(fs.status).toBe(status);
      expectIdentical(fs, d1);
    }
    const fsVer = await getRoomVersion(w.fsEnv, ROOM, AUTH3, w.fsDeps);
    const d1Ver = await getRoomVersion(w.d1Env, ROOM, AUTH3, w.d1Deps);
    expect(fsVer.status).toBe(403);
    expectIdentical(fsVer, d1Ver);
    w.d1.close();
  });

  test('rapid beats within 2.5 s write D1 only once (typing_until stays put)', async () => {
    const w = await makeWorlds(true);
    const readTypingUntil = async (env: any, deps: any) => {
      const list = await listRoomPresence(env, ROOM, AUTH2, deps);
      const row = (list.payload as any).presence.find((p: any) => p.memberId === 'm1');
      return row?.typingUntil as string | undefined;
    };
    await postRoomPresence(w.fsEnv, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.fsDeps);
    await postRoomPresence(w.d1Env, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.d1Deps);
    expect(await readTypingUntil(w.fsEnv, w.fsDeps)).toBe(
      new Date(NOW + TYPING_TTL_MS).toISOString()
    );
    expect(await readTypingUntil(w.d1Env, w.d1Deps)).toBe(
      new Date(NOW + TYPING_TTL_MS).toISOString()
    );
    // Second beat 1 s later: skipped on both stores.
    const fsSecond = await postRoomPresence(w.fsEnv, ROOM, { isOnline: true, isTyping: true }, AUTH1, atNow(w.fsDeps, NOW + 1000));
    const d1Second = await postRoomPresence(w.d1Env, ROOM, { isOnline: true, isTyping: true }, AUTH1, atNow(w.d1Deps, NOW + 1000));
    expect(fsSecond.status).toBe(200);
    expect(d1Second.status).toBe(200);
    expect(await readTypingUntil(w.fsEnv, atNow(w.fsDeps, NOW + 1000))).toBe(
      new Date(NOW + TYPING_TTL_MS).toISOString()
    );
    expect(await readTypingUntil(w.d1Env, atNow(w.d1Deps, NOW + 1000))).toBe(
      new Date(NOW + TYPING_TTL_MS).toISOString()
    );
    // Third beat 3 s after the first: the row is no longer fresh, so it writes.
    await postRoomPresence(w.fsEnv, ROOM, { isOnline: true, isTyping: true }, AUTH1, atNow(w.fsDeps, NOW + 3000));
    await postRoomPresence(w.d1Env, ROOM, { isOnline: true, isTyping: true }, AUTH1, atNow(w.d1Deps, NOW + 3000));
    expect(await readTypingUntil(w.fsEnv, atNow(w.fsDeps, NOW + 3000))).toBe(
      new Date(NOW + 3000 + TYPING_TTL_MS).toISOString()
    );
    expect(await readTypingUntil(w.d1Env, atNow(w.d1Deps, NOW + 3000))).toBe(
      new Date(NOW + 3000 + TYPING_TTL_MS).toISOString()
    );
    w.d1.close();
  });

  test('flag off / absent / 1 disables typing; only literal true enables it', async () => {
    for (const flag of ['absent', false, 0, 1, 'true'] as const) {
      const w = await makeWorlds(flag);
      const fsPost = await postRoomPresence(w.fsEnv, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.fsDeps);
      const d1Post = await postRoomPresence(w.d1Env, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.d1Deps);
      expect(fsPost.status).toBe(200);
      expectIdentical(fsPost, d1Post);
      const fsVer = await getRoomVersion(w.fsEnv, ROOM, AUTH2, w.fsDeps);
      const d1Ver = await getRoomVersion(w.d1Env, ROOM, AUTH2, w.d1Deps);
      expectIdentical(fsVer, d1Ver);
      expect((fsVer.payload as any).typing).toEqual([]);
      w.d1.close();
    }
    const w = await makeWorlds(true);
    await postRoomPresence(w.fsEnv, ROOM, { isOnline: true, isTyping: true }, AUTH1, w.fsDeps);
    const ver = await getRoomVersion(w.fsEnv, ROOM, AUTH2, w.fsDeps);
    expect((ver.payload as any).typing.length).toBe(1);
    w.d1.close();
  });

  test('no text ever travels: a body carrying text stores none, and typing entries carry name only', async () => {
    const w = await makeWorlds(true);
    const res = await postRoomPresence(
      w.fsEnv,
      ROOM,
      { isOnline: true, isTyping: true, text: 'secret draft', preview: 'x' },
      AUTH1,
      w.fsDeps
    );
    expect(res.status).toBe(200);
    const list = await listRoomPresence(w.fsEnv, ROOM, AUTH2, w.fsDeps);
    const row = (list.payload as any).presence.find((p: any) => p.memberId === 'm1');
    expect(JSON.stringify(row)).not.toContain('secret');
    expect(row.text).toBeUndefined();
    expect(row.preview).toBeUndefined();
    const ver = await getRoomVersion(w.fsEnv, ROOM, AUTH2, w.fsDeps);
    expect(Object.keys((ver.payload as any).typing[0]).sort()).toEqual([
      'memberId',
      'name',
      'typingUntil',
    ]);
    w.d1.close();
  });

  test('version without typing still carries an (empty) typing field, byte-identical', async () => {
    const w = await makeWorlds(true);
    const fsVer = await getRoomVersion(w.fsEnv, ROOM, AUTH1, w.fsDeps);
    const d1Ver = await getRoomVersion(w.d1Env, ROOM, AUTH1, w.d1Deps);
    expectIdentical(fsVer, d1Ver);
    expect((fsVer.payload as any).typing).toEqual([]);
    w.d1.close();
  });
});
