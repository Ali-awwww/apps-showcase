// Member-messages panel + unique avatar icons per room.
// Sender filter: membership-checked, newest first. Icon change to a
// taken preset is rejected 409; approval re-resolves instead.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  approveJoinRequest,
  submitJoinRequest,
  updateOwnMemberProfile,
} from '../functions/api/_lib/rooms-api';
import {
  TEST_ENV as ENV,
  guardDepsFor as depsFor,
  makeFakeKv as makeKv,
  newFakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);
const T1 = new Date(NOW - 30000);
const T2 = new Date(NOW);

async function buildDb() {
  const db = newFakeDb();
  db.docs.set('platformConfig/chatapi', { readApiEnabled: true });
  db.docs.set('rooms/room1', { name: 'غرفة', code: 'CODE1', creatorUid: 'uid1', createdAt: T0 });
  db.docs.set('rooms/room1/members/mem1', {
    name: 'علي', status: 'approved', roomCode: 'CODE1', isCreator: true,
    userId: 'uid1', proofId: 'p1', createdAt: T0, updatedAt: T0,
  });
  db.docs.set('rooms/room1/members/mem2', {
    name: 'خالد', status: 'approved', roomCode: 'CODE1', isCreator: false,
    userId: 'uid2', proofId: 'p2', createdAt: T0, updatedAt: T0,
  });
  db.docs.set('rooms/room1/messages/m1', {
    senderName: 'علي', memberId: 'mem1', senderUid: 'uid1', text: 'أولى', ts: T0,
  });
  db.docs.set('rooms/room1/messages/m2', {
    senderName: 'خالد', memberId: 'mem2', senderUid: 'uid2', text: 'من خالد', ts: T1,
  });
  db.docs.set('rooms/room1/messages/m3', {
    senderName: 'علي', memberId: 'mem1', senderUid: 'uid1', text: 'أخيرة', ts: T2,
  });
  const token = 'chat_testtoken1234567890abcdefghij';
  db.docs.set(`botTokens/${await sha256Hex(token)}`, {
    uid: 'uid1', tokenId: 'tok1', rooms: ['room1'], revoked: false,
    createdAt: T0, lastUsedAt: new Date(NOW - 2 * 60 * 60 * 1000),
  });
  return { db, token };
}

describe('senderUid filter', () => {
  test('only that sender, newest first', async () => {
    const { db, token } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV, { roomId: 'room1', senderUid: 'uid1' }, `Bearer ${token}`, depsFor(db, kv)
    );
    expect(res.status).toBe(200);
    const msgs = res.payload.messages as Array<Record<string, unknown>>;
    expect(msgs.map((m) => m.id)).toEqual(['m3', 'm1']);
    expect(res.payload.nextCursor).toBeNull();
  });

  test('non-member still 403 with filter', async () => {
    const { db } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV, { roomId: 'room1', senderUid: 'uid1' }, null, depsFor(db, kv)
    );
    expect(res.status).toBe(401);
  });

  test('invalid senderUid 400', async () => {
    const { db, token } = await buildDb();
    const { kv } = makeKv();
    const res = await fetchRoomMessagesPage(
      ENV, { roomId: 'room1', senderUid: 'bad uid!' }, `Bearer ${token}`, depsFor(db, kv)
    );
    expect(res.status).toBe(400);
  });
});

const SCHEMA =
  readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0009_member_type_media_duration.sql', import.meta.url), 'utf-8');
const CODE = '12345678';

async function seedIcons() {
  const d1 = createSqliteD1(SCHEMA);
  const run = async (sql: string, ...p: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...p).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify({ readApiEnabled: true, writeApiEnabled: true })
  );
  for (const uid of ['uid1', 'uid2', 'uid3']) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
      uid, uid, uid, uid, 'active'
    );
  }
  await run(
    'INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, members_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1000, 1000)',
    'room1', 'room1', CODE, 'tok', 'uid1'
  );
  const member = (id: string, uid: string, icon: string, creator = 0) =>
    run(
      'INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, avatar_type, avatar_icon, proof_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1000, 1000)',
      id, 'room1', uid, 'approved', CODE, creator, uid, 'icon', icon, 'p'
    );
  await member('m1', 'uid1', 'shield', 1);
  await member('m2', 'uid2', 'rocket');
  const store = new D1ChatStore(d1);
  const deps = () => ({
    store,
    verifyIdToken: (t: string) => Promise.resolve(t.replace('id-', '') || null),
    nowMs: NOW,
  });
  return { store, deps };
}

describe('unique avatar icons per room', () => {
  test('changing to a taken icon is rejected 409 Arabic; free icon ok', async () => {
    const { store, deps } = await seedIcons();
    const taken = await updateOwnMemberProfile(
      ENV, 'room1', 'm2',
      { avatar: { avatarType: 'icon', avatarIcon: 'shield' } },
      'Bearer id-uid2', deps() as any
    );
    expect(taken.status).toBe(409);
    expect(String(taken.payload.error)).toContain('مستخدمة');
    expect((await store.getRoomMember('room1', 'm2'))?.data.avatarIcon).toBe('rocket');
    const free = await updateOwnMemberProfile(
      ENV, 'room1', 'm2',
      { avatar: { avatarType: 'icon', avatarIcon: 'crown' } },
      'Bearer id-uid2', deps() as any
    );
    expect(free.status).toBe(200);
    expect((await store.getRoomMember('room1', 'm2'))?.data.avatarIcon).toBe('crown');
  });

  test('approval re-resolves a taken icon to a free one', async () => {
    const { store, deps } = await seedIcons();
    const req = await submitJoinRequest(
      ENV, 'room1',
      { name: 'New', avatar: { avatarType: 'icon', avatarIcon: 'shield' } },
      'Bearer id-uid3', deps() as any
    );
    expect(req.status).toBe(201);
    const approved = await approveJoinRequest(
      ENV, 'room1', String(req.payload.requestId), 'Bearer id-uid1', deps() as any
    );
    expect(approved.status).toBe(200);
    const joined = await store.findRoomMemberByUser('room1', 'uid3');
    expect(joined?.data.avatarIcon).not.toBe('shield');
    expect(joined?.data.avatarIcon).toBeTruthy();
  });
});
