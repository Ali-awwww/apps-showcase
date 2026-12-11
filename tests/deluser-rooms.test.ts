// SPEC-DELUSER-ROOMS-1.0.0 §D1 — dashboard per-user rooms (TDD RED
// first). getDevDashboard returns `rooms` + `roomsTotal` per user,
// from the batched user_rooms pointer read (Option A): role IN
// ('creator','member'), pending excluded, dangling pointers dropped,
// links follow the users-section cursor, cap 100/user with a true
// total. Both stores must agree byte-for-byte.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { getDevDashboard } from '../functions/api/_lib/dev-api';
import {
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const SCHEMA = readFileSync(
  new URL('../migrations/0001_init.sql', import.meta.url),
  'utf-8'
) + readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8');

const NOW = 1780000000000;
const DEV_UID = 'uid9';

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1',
    'id-uid2': 'uid2',
    'id-uid3': 'uid3',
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
  put('platformConfig/developer', { uid: DEV_UID });
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'bob'],
    ['uid3', 'charlie'],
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
  for (const [id, name, code, ts] of [
    ['room1', 'Room One', '12345678', 1000],
    ['room2', 'Room Two', '12345679', 4000],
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
  // Pending is NOT membership: must not appear in rooms/roomsTotal.
  put('users/uid2/rooms/room2', {
    roomId: 'room2',
    roomName: 'Room Two',
    role: 'pending',
    roomCode: '12345679',
    memberId: 'm2',
    memberName: 'Bob',
    updatedAt: new Date(1000),
  });
  // Dangling pointer: the room no longer exists — must be dropped.
  put('users/uid3/rooms/room-gone', {
    roomId: 'room-gone',
    roomName: 'Ghost Room',
    role: 'member',
    roomCode: '00000000',
    memberName: 'Charlie',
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
    JSON.stringify({ uid: DEV_UID })
  );
  for (const [uid, name, dev] of [
    ['uid1', 'alice', 0],
    ['uid2', 'bob', 0],
    ['uid3', 'charlie', 0],
    ['uid9', 'dev', 1],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
      uid, name, name, name[0].toUpperCase() + name.slice(1), dev
    );
  }
  for (const [id, name, code, ts] of [
    ['room1', 'Room One', '12345678', 1000],
    ['room2', 'Room Two', '12345679', 4000],
  ] as const) {
    await run(
      'INSERT INTO rooms (room_id, name, description, code, creator_token, creator_uid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, name, 'desc', code, 'tok1', 'uid1', ts, ts
    );
  }
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, creator_token, member_id, member_name, updated_at) VALUES ('uid1', 'room1', 'Room One', 'creator', '12345678', 'tok1', 'm1', 'Alice', 1000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, member_id, member_name, updated_at) VALUES ('uid2', 'room1', 'Room One', 'member', '12345678', 'm2', 'Bob', 1000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, member_id, member_name, updated_at) VALUES ('uid2', 'room2', 'Room Two', 'pending', '12345679', NULL, 'Bob', 1000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, member_id, member_name, updated_at) VALUES ('uid3', 'room-gone', 'Ghost Room', 'member', '00000000', 'm3', 'Charlie', 1000)"
  );
}

// A user in 105 rooms: the list caps at 100, roomsTotal stays true.
async function seedCapUser(
  db: FakeDb,
  d1: ReturnType<typeof createSqliteD1>
) {
  const put = (path: string, data: Record<string, unknown>) => {
    db.docs.set(path, data);
  };
  put('users/uid5', {
    uid: 'uid5',
    username: 'eve',
    usernameLower: 'eve',
    displayName: 'Eve',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  await d1
    .prepare(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 1000, 1000)'
    )
    .bind('uid5', 'eve', 'eve', 'Eve')
    .run();
  for (let i = 0; i < 105; i++) {
    const id = `room-cap-${String(i).padStart(3, '0')}`;
    put(`rooms/${id}`, {
      name: `Cap Room ${i}`,
      description: 'desc',
      code: '12345678',
      creatorToken: 'tok1',
      creatorUid: 'uid1',
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });
    put(`users/uid5/rooms/${id}`, {
      roomId: id,
      roomName: `Cap Room ${i}`,
      role: 'member',
      roomCode: '12345678',
      memberId: `m-cap-${i}`,
      memberName: 'Eve',
      updatedAt: new Date(1000),
    });
    await d1
      .prepare(
        'INSERT INTO rooms (room_id, name, description, code, creator_token, creator_uid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(id, `Cap Room ${i}`, 'desc', '12345678', 'tok1', 'uid1', 1000, 1000)
      .run();
    await d1
      .prepare(
        'INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, member_id, member_name, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1000)'
      )
      .bind('uid5', id, `Cap Room ${i}`, 'member', '12345678', `m-cap-${i}`, 'Eve')
      .run();
  }
}

async function makeWorlds(opts?: { capUser?: boolean }) {
  const db = newFakeDb();
  await seedFirestore(db);
  const fsKv = makeFakeKv();
  const fsDeps: any = {
    ...guardDepsFor(db, fsKv.kv, NOW),
    verifyIdToken,
  };
  const d1 = createSqliteD1(SCHEMA);
  await seedD1(d1);
  const d1Kv = makeFakeKv();
  const d1Deps: any = {
    store: new D1ChatStore(d1),
    kv: d1Kv.kv,
    nowMs: NOW,
    verifyIdToken,
  };
  if (opts?.capUser) await seedCapUser(db, d1);
  const fsEnv: Record<string, string> = { CHAT_ALLOW_FIRESTORE_FALLBACK: '1' };
  const d1Env: Record<string, string> = {};
  return { fsEnv, d1Env, fsDeps, d1Deps };
}

const AUTH9 = 'Bearer id-uid9';

function usersByUid(payload: Record<string, unknown>) {
  const users = payload.users as Array<Record<string, unknown>>;
  return new Map(users.map((u) => [u.uid as string, u]));
}

describe('SPEC-DELUSER-ROOMS §D1: dashboard per-user rooms', () => {
  test('creator + member + empty: rooms and roomsTotal per user, pending excluded', async () => {
    const w = await makeWorlds();
    const fs = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps);
    const d1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps);
    expect(fs.status).toBe(200);
    expect(d1.status).toBe(200);
    // Byte-identical across stores.
    expect(fs.payload).toEqual(d1.payload);
    const byUid = usersByUid(d1.payload);
    // alice created room1.
    expect(byUid.get('uid1')!.rooms).toEqual([
      { roomId: 'room1', roomName: 'Room One', role: 'creator' },
    ]);
    expect(byUid.get('uid1')!.roomsTotal).toBe(1);
    // bob is a member of room1; the pending room2 row is NOT membership.
    expect(byUid.get('uid2')!.rooms).toEqual([
      { roomId: 'room1', roomName: 'Room One', role: 'member' },
    ]);
    expect(byUid.get('uid2')!.roomsTotal).toBe(1);
    // charlie is in no room (his only pointer is dangling — see below).
    expect(byUid.get('uid3')!.rooms).toEqual([]);
    expect(byUid.get('uid3')!.roomsTotal).toBe(0);
    // the developer row itself carries the fields too.
    expect(byUid.get('uid9')!.rooms).toEqual([]);
    expect(byUid.get('uid9')!.roomsTotal).toBe(0);
  });

  test('dangling user_rooms pointer (room gone) is dropped from rooms and roomsTotal', async () => {
    const w = await makeWorlds();
    const d1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps);
    const charlie = usersByUid(d1.payload).get('uid3')!;
    expect(charlie.rooms).toEqual([]);
    expect(charlie.roomsTotal).toBe(0);
    const fs = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps);
    expect(usersByUid(fs.payload).get('uid3')).toEqual(charlie);
  });

  test('pagination: links follow the users-section cursor, no leak across pages', async () => {
    const w = await makeWorlds();
    // All createdAt=1000: uid DESC tiebreak → uid9, uid3, uid2, uid1.
    const p1fs = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps, { users_limit: '2' });
    const p1d1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps, { users_limit: '2' });
    expect(p1fs.payload).toEqual(p1d1.payload);
    expect(
      (p1d1.payload as any).users.map((u: any) => u.uid)
    ).toEqual(['uid9', 'uid3']);
    for (const u of (p1d1.payload as any).users) {
      expect(u.rooms).toEqual([]);
      expect(u.roomsTotal).toBe(0);
    }
    const c1 = (p1d1.payload as any).pagination.users.nextCursor as string;
    const p2fs = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps, {
      users_limit: '2',
      users_cursor: c1,
    });
    const p2d1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps, {
      users_limit: '2',
      users_cursor: c1,
    });
    expect(p2fs.payload).toEqual(p2d1.payload);
    expect(
      (p2d1.payload as any).users.map((u: any) => u.uid)
    ).toEqual(['uid2', 'uid1']);
    const byUid = usersByUid(p2d1.payload);
    expect(byUid.get('uid2')!.rooms).toEqual([
      { roomId: 'room1', roomName: 'Room One', role: 'member' },
    ]);
    expect(byUid.get('uid1')!.rooms).toEqual([
      { roomId: 'room1', roomName: 'Room One', role: 'creator' },
    ]);
  });

  test('cap 100 per user with a true roomsTotal', async () => {
    const w = await makeWorlds({ capUser: true });
    const fs = await getDevDashboard(w.fsEnv, AUTH9, w.fsDeps);
    const d1 = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps);
    expect(fs.payload).toEqual(d1.payload);
    const eve = usersByUid(d1.payload).get('uid5')!;
    expect((eve.rooms as unknown[]).length).toBe(100);
    expect(eve.roomsTotal).toBe(105);
    // Most recent first (updated_at DESC, room_id DESC tiebreak).
    expect((eve.rooms as Array<Record<string, unknown>>)[0].roomId).toBe(
      'room-cap-104'
    );
    expect((eve.rooms as Array<Record<string, unknown>>)[99].roomId).toBe(
      'room-cap-005'
    );
  });

  test('response shape: every user row carries rooms[] + roomsTotal', async () => {
    const w = await makeWorlds();
    const res = await getDevDashboard(w.d1Env, AUTH9, w.d1Deps);
    for (const u of res.payload.users as Array<Record<string, unknown>>) {
      expect(Array.isArray(u.rooms)).toBe(true);
      expect(typeof u.roomsTotal).toBe('number');
    }
  });
});
