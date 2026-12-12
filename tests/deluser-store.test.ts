// SPEC-DELUSER-1.0.0 §7.2 — store tests: deleteUserCascade +
// listRoomsByCreatorUid on both stores, and migration 0003.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  guardDepsFor,
  newFakeDb,
  makeFakeKv,
  type FakeDb,
} from './helpers/chatapi-fake';

const SCHEMA =
  readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0003_creator_uid_index.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0004_push_subscriptions.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0006_room_reports.sql', import.meta.url), 'utf-8');

const EMPTY_COUNTS = {
  users: 0,
  usernames: 0,
  userRooms: 0,
  roomMembers: 0,
  presence: 0,
  iconClaims: 0,
  joinRequests: 0,
  botTokens: 0,
  userBotTokens: 0,
  webhooks: 0,
  webhookSecrets: 0,
  roomMessages: 0,
  decisions: 0,
  memberHistory: 0,
  reports: 0,
};

async function seedD1Minimal(d1: ReturnType<typeof createSqliteD1>) {
  const run = async (sql: string, ...params: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...params).run();
  };
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'bob'],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 1000, 1000)',
      uid, name, name, name[0].toUpperCase() + name.slice(1)
    );
    await run(
      'INSERT INTO usernames (username_hash, uid, username, created_at) VALUES (?, ?, ?, 1000)',
      await sha256Hex(name), uid, name
    );
  }
  await run(
    "INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, created_at, updated_at) VALUES ('room1', 'Room One', '12345678', 'tok1', 'uid1', 1000, 1000)"
  );
  await run(
    "INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, created_at, updated_at) VALUES ('room2', 'Room Two', '12345679', 'tok1', 'uid1', 2000, 2000)"
  );
  await run(
    "INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, created_at, updated_at) VALUES ('room3', 'Room Three', '12345680', 'tok1', 'uid2', 3000, 3000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, member_id, member_name, updated_at) VALUES ('uid2', 'room1', 'Room One', 'member', '12345678', 'm2', 'Bob', 1000)"
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m2', 'room1', 'Bob', 'approved', '12345678', 0, 'uid2', 'p2', 1000, 1000)"
  );
  await run(
    "INSERT INTO presence (room_id, member_id, uid, name, is_creator, is_online, room_code, last_seen) VALUES ('room1', 'm2', 'uid2', 'Bob', 0, 1, '12345678', 1000)"
  );
  await run(
    "INSERT INTO icon_claims (room_id, icon_id, member_id, user_id, created_at) VALUES ('room1', 'icon1', 'm2', 'uid2', 1000)"
  );
  await run(
    "INSERT INTO join_requests (request_id, room_id, name, room_code, uid, created_at) VALUES ('req1', 'room2', 'Bob', '12345679', 'uid2', 1000)"
  );
  // SPEC-DELUSER-ROOMS §B2: the target's message (+ alice's reply to
  // it), decisions and member history.
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, room_code, ts, via_api) VALUES ('msg-bob', 'room1', 'Bob', 'm2', 'uid2', 'Bob here', '12345678', 1001, 1)"
  );
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, room_code, ts, via_api) VALUES ('msg-alice', 'room1', 'Alice', 'm1', 'uid1', 'Alice here', '12345678', 1000, 1)"
  );
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, reply_to_message_id, room_code, ts, via_api) VALUES ('msg-reply', 'room1', 'Alice', 'm1', 'uid1', 'reply to Bob', 'msg-bob', '12345678', 1002, 1)"
  );
  await run(
    "INSERT INTO decisions (request_id, room_id, name, status, uid, proof_id, ts) VALUES ('req1', 'room2', 'Bob', 'approved', 'uid2', 'p1', 1000)"
  );
  await run(
    "INSERT INTO decisions (request_id, room_id, name, status, uid, proof_id, ts) VALUES ('req-alice', 'room1', 'Alice', 'approved', 'uid1', 'p0', 1000)"
  );
  await run(
    "INSERT INTO member_history (history_id, room_id, member_id, member_name, event_type, room_code, proof_id, ts) VALUES ('h-m2', 'room1', 'm2', 'Bob', 'joined', '12345678', 'p2', 1000)"
  );
  // Another member's history event in the same room must survive.
  await run(
    "INSERT INTO member_history (history_id, room_id, member_id, member_name, event_type, room_code, proof_id, ts) VALUES ('h-m1', 'room1', 'm1', 'Alice', 'joined', '12345678', 'p0', 1000)"
  );
  // Report-cascade: bob reported in room1 + room2 (details carry his
  // words); alice's report in room1 must survive bob's delete.
  await run(
    "INSERT INTO room_reports (report_id, room_id, message_id, reporter_uid, reporter_name, reason, details, created_at) VALUES ('rep-bob-1', 'room1', 'msg-alice', 'uid2', 'Bob', 'spam', 'bob words', 1000)"
  );
  await run(
    "INSERT INTO room_reports (report_id, room_id, message_id, reporter_uid, reporter_name, reason, details, created_at) VALUES ('rep-bob-2', 'room2', 'msg-x', 'uid2', 'Bob', 'abuse', NULL, 1000)"
  );
  await run(
    "INSERT INTO room_reports (report_id, room_id, message_id, reporter_uid, reporter_name, reason, details, created_at) VALUES ('rep-alice', 'room1', 'msg-bob', 'uid1', 'Alice', 'other', 'alice words', 1000)"
  );
  const hash2 = await sha256Hex('chat_contracttoken0000000000000002');
  await run(
    'INSERT INTO bot_tokens (token_hash, token_id, uid, rooms, revoked, created_at, last_used_at) VALUES (?, ?, ?, ?, 0, 1000, NULL)',
    hash2, 'tok2', 'uid2', JSON.stringify(['room1'])
  );
  await run(
    'INSERT INTO user_bot_tokens (token_id, uid, name, rooms, token_hash, created_at, last_used_at, revoked) VALUES (?, ?, ?, ?, ?, 1000, NULL, 0)',
    'tok2', 'uid2', 't2', JSON.stringify(['room1']), hash2
  );
  await run(
    "INSERT INTO webhooks (webhook_id, uid, url, rooms, name, enabled, status, consecutive_failures, created_at) VALUES ('wh2', 'uid2', 'https://example.invalid/hook', ?, 'w2', 1, 'active', 0, 1000)",
    JSON.stringify(['room1'])
  );
  await run(
    "INSERT INTO webhook_secrets (webhook_id, owner_uid, secret, secret_hash, created_at) VALUES ('wh2', 'uid2', 's3cret', 'h', 1000)"
  );
  return { hash2 };
}

async function seedFsMinimal(db: FakeDb) {
  const put = (path: string, data: Record<string, unknown>) => {
    db.docs.set(path, data);
  };
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'bob'],
  ] as const) {
    put(`users/${uid}`, {
      uid,
      username: name,
      usernameLower: name,
      displayName: name[0].toUpperCase() + name.slice(1),
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });
    put(`usernames/${await sha256Hex(name)}`, { uid, username: name });
  }
  for (const [id, name, ts, creator] of [
    ['room1', 'Room One', 1000, 'uid1'],
    ['room2', 'Room Two', 2000, 'uid1'],
    ['room3', 'Room Three', 3000, 'uid2'],
  ] as const) {
    put(`rooms/${id}`, {
      name,
      code: '12345678',
      creatorToken: 'tok1',
      creatorUid: creator,
      createdAt: new Date(ts),
      updatedAt: new Date(ts),
    });
  }
  put('users/uid2/rooms/room1', {
    roomId: 'room1',
    roomName: 'Room One',
    role: 'member',
    roomCode: '12345678',
    memberId: 'm2',
    memberName: 'Bob',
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
  put('rooms/room1/presence/m2', {
    uid: 'uid2',
    name: 'Bob',
    isCreator: false,
    isOnline: true,
    lastSeen: new Date(1000),
  });
  put('rooms/room1/iconClaims/icon1', {
    memberId: 'm2',
    userId: 'uid2',
    createdAt: new Date(1000),
  });
  put('rooms/room2/joinRequests/req1', {
    uid: 'uid2',
    name: 'Bob',
    roomCode: '12345679',
    createdAt: new Date(1000),
  });
  // SPEC-DELUSER-ROOMS §B2: the target's message (+ alice's reply to
  // it), decisions and member history.
  put('rooms/room1/messages/msg-bob', {
    senderName: 'Bob',
    memberId: 'm2',
    senderUid: 'uid2',
    text: 'Bob here',
    roomCode: '12345678',
    ts: new Date(1001),
    viaApi: true,
  });
  put('rooms/room1/messages/msg-alice', {
    senderName: 'Alice',
    memberId: 'm1',
    senderUid: 'uid1',
    text: 'Alice here',
    roomCode: '12345678',
    ts: new Date(1000),
    viaApi: true,
  });
  put('rooms/room1/messages/msg-reply', {
    senderName: 'Alice',
    memberId: 'm1',
    senderUid: 'uid1',
    text: 'reply to Bob',
    replyToMessageId: 'msg-bob',
    roomCode: '12345678',
    ts: new Date(1002),
    viaApi: true,
  });
  put('rooms/room2/decisions/req1', {
    uid: 'uid2',
    name: 'Bob',
    status: 'approved',
    memberId: 'm2',
    proofId: 'p1',
    ts: new Date(1000),
  });
  put('rooms/room1/decisions/req-alice', {
    uid: 'uid1',
    name: 'Alice',
    status: 'approved',
    memberId: 'm1',
    proofId: 'p0',
    ts: new Date(1000),
  });
  put('rooms/room1/memberHistory/h-m2', {
    memberId: 'm2',
    memberName: 'Bob',
    eventType: 'joined',
    roomCode: '12345678',
    proofId: 'p2',
    ts: new Date(1000),
  });
  // Another member's history event in the same room must survive.
  put('rooms/room1/memberHistory/h-m1', {
    memberId: 'm1',
    memberName: 'Alice',
    eventType: 'joined',
    roomCode: '12345678',
    proofId: 'p0',
    ts: new Date(1000),
  });
  // Report-cascade: same three reports as the D1 seed.
  put('rooms/room1/reports/rep-bob-1', {
    messageId: 'msg-alice', reporterUid: 'uid2', reporterName: 'Bob',
    reason: 'spam', details: 'bob words', createdAt: new Date(1000),
  });
  put('rooms/room2/reports/rep-bob-2', {
    messageId: 'msg-x', reporterUid: 'uid2', reporterName: 'Bob',
    reason: 'abuse', createdAt: new Date(1000),
  });
  put('rooms/room1/reports/rep-alice', {
    messageId: 'msg-bob', reporterUid: 'uid1', reporterName: 'Alice',
    reason: 'other', details: 'alice words', createdAt: new Date(1000),
  });
  const hash2 = await sha256Hex('chat_contracttoken0000000000000002');
  put(`botTokens/${hash2}`, {
    uid: 'uid2',
    tokenId: 'tok2',
    rooms: ['room1'],
    revoked: false,
    createdAt: new Date(1000),
    lastUsedAt: null,
  });
  put('users/uid2/botTokens/tok2', {
    name: 't2',
    rooms: ['room1'],
    tokenHash: hash2,
    createdAt: new Date(1000),
    lastUsedAt: null,
    revoked: false,
  });
  put('users/uid2/webhooks/wh2', {
    url: 'https://example.invalid/hook',
    rooms: ['room1'],
    name: 'w2',
    enabled: true,
    createdAt: new Date(1000),
  });
  put('webhookSecrets/wh2', {
    ownerUid: 'uid2',
    secret: 's3cret',
    secretHash: 'h',
    createdAt: new Date(1000),
  });
  return { hash2 };
}

describe('SPEC-DELUSER §7.2: store cascade', () => {
  test('deleteUserCascade (D1): exact counts, rows gone, user B untouched', async () => {
    const d1 = createSqliteD1(SCHEMA);
    const { hash2 } = await seedD1Minimal(d1);
    const store = new D1ChatStore(d1);
    const counts = await store.deleteUserCascade('uid2');
    expect(counts).toEqual({
      users: 1,
      usernames: 1,
      userRooms: 1,
      roomMembers: 1,
      presence: 1,
      iconClaims: 1,
      joinRequests: 1,
      botTokens: 1,
      userBotTokens: 1,
      webhooks: 1,
      webhookSecrets: 1,
      roomMessages: 1,
      decisions: 1,
      memberHistory: 1,
      reports: 2,
    });
    expect(await store.getUser('uid2')).toBeNull();
    expect(await store.getUsernameClaim(await sha256Hex('bob'))).toBeNull();
    expect(await store.getBotTokenByHash(hash2)).toBeNull();
    expect(await store.getWebhookSecret('wh2')).toBeNull();
    // Blast radius: uid1's rows survive intact.
    expect(await store.getUser('uid1')).not.toBeNull();
    expect(await store.getUsernameClaim(await sha256Hex('alice'))).not.toBeNull();
    expect(await store.getRoom('room1')).not.toBeNull();
    // Bob's reports (both rooms) are gone; alice's report survives.
    const reps = await d1
      .prepare('SELECT report_id FROM room_reports ORDER BY report_id')
      .all<{ report_id: string }>();
    expect(reps.results.map((r) => r.report_id)).toEqual(['rep-alice']);
    // Second call is a no-op of zeros (idempotent cascade).
    expect(await store.deleteUserCascade('uid2')).toEqual(EMPTY_COUNTS);
  });

  test('deleteUserCascade (Firestore): same counts, same rows gone', async () => {
    const db = newFakeDb();
    const { hash2 } = await seedFsMinimal(db);
    const kv = makeFakeKv();
    const deps: any = { ...guardDepsFor(db, kv.kv, 1780000000000) };
    // Resolve the reference store through the same seam the handlers use.
    const { resolveChatStore } = await import('../functions/api/_lib/notify-guard');
    const store = (await resolveChatStore(
      { CHAT_ALLOW_FIRESTORE_FALLBACK: '1', FCM_SERVICE_ACCOUNT_JSON: '' },
      deps
    ))!;
    // resolveChatStore needs a service account or accessToken; the
    // guard deps carry accessToken 'test-access-token'.
    const counts = await store.deleteUserCascade('uid2');
    expect(counts).toEqual({
      users: 1,
      usernames: 1,
      userRooms: 1,
      roomMembers: 1,
      presence: 1,
      iconClaims: 1,
      joinRequests: 1,
      botTokens: 1,
      userBotTokens: 1,
      webhooks: 1,
      webhookSecrets: 1,
      roomMessages: 1,
      decisions: 1,
      memberHistory: 1,
      reports: 2,
    });
    expect(await store.getUser('uid2')).toBeNull();
    expect(await store.getUsernameClaim(await sha256Hex('bob'))).toBeNull();
    expect(await store.getBotTokenByHash(hash2)).toBeNull();
    expect(await store.getWebhookSecret('wh2')).toBeNull();
    expect(await store.getUser('uid1')).not.toBeNull();
    expect(await store.getUsernameClaim(await sha256Hex('alice'))).not.toBeNull();
    expect(db.docs.has('rooms/room1/reports/rep-bob-1')).toBe(false);
    expect(db.docs.has('rooms/room2/reports/rep-bob-2')).toBe(false);
    expect(db.docs.has('rooms/room1/reports/rep-alice')).toBe(true);
    expect(await store.deleteUserCascade('uid2')).toEqual(EMPTY_COUNTS);
  });

  test('deleteUserCascade deletes only the target’s messages/decisions/history (both stores)', async () => {
    // D1 side.
    const d1 = createSqliteD1(SCHEMA);
    await seedD1Minimal(d1);
    const d1Store = new D1ChatStore(d1);
    await d1Store.deleteUserCascade('uid2');
    const d1Msgs = await d1Store.listRoomMessages('room1', 100);
    expect(d1Msgs.map((m: any) => m.id).sort()).toEqual([
      'msg-alice',
      'msg-reply',
    ]);
    expect(await d1Store.getDecision('room2', 'req1')).toBeNull();
    expect(await d1Store.getDecision('room1', 'req-alice')).not.toBeNull();
    const d1Hist = await d1
      .prepare('SELECT history_id FROM member_history ORDER BY history_id')
      .all<{ history_id: string }>();
    expect(d1Hist.results.map((r) => r.history_id)).toEqual(['h-m1']);

    // Firestore side.
    const db = newFakeDb();
    await seedFsMinimal(db);
    const kv = makeFakeKv();
    const deps: any = { ...guardDepsFor(db, kv.kv, 1780000000000) };
    const { resolveChatStore } = await import('../functions/api/_lib/notify-guard');
    const fsStore = (await resolveChatStore(
      { CHAT_ALLOW_FIRESTORE_FALLBACK: '1', FCM_SERVICE_ACCOUNT_JSON: '' },
      deps
    ))!;
    await fsStore.deleteUserCascade('uid2');
    const fsMsgs = await fsStore.listRoomMessages('room1', 100);
    expect(fsMsgs.map((m: any) => m.id).sort()).toEqual([
      'msg-alice',
      'msg-reply',
    ]);
    expect(await fsStore.getDecision('room2', 'req1')).toBeNull();
    expect(await fsStore.getDecision('room1', 'req-alice')).not.toBeNull();
    expect(db.docs.has('rooms/room1/memberHistory/h-m2')).toBe(false);
    expect(db.docs.has('rooms/room1/memberHistory/h-m1')).toBe(true);
  });


  test('deleteRoomCascade: reports in the room go, other rooms untouched (both stores)', async () => {
    const expected = {
      messages: 3,
      members: 1,
      joinRequests: 0,
      decisions: 1,
      memberHistory: 2,
      creatorProofs: 0,
      presence: 1,
      userRooms: 1,
      reports: 2,
    };
    // D1 side.
    const d1 = createSqliteD1(SCHEMA);
    await seedD1Minimal(d1);
    const d1Store = new D1ChatStore(d1);
    expect(await d1Store.deleteRoomCascade('room1')).toEqual(expected);
    expect(await d1Store.getRoom('room1')).toBeNull();
    const reps = await d1
      .prepare('SELECT report_id FROM room_reports ORDER BY report_id')
      .all<{ report_id: string }>();
    expect(reps.results.map((r) => r.report_id)).toEqual(['rep-bob-2']);

    // Firestore side.
    const db = newFakeDb();
    await seedFsMinimal(db);
    const kv = makeFakeKv();
    const deps: any = { ...guardDepsFor(db, kv.kv, 1780000000000) };
    const { resolveChatStore } = await import('../functions/api/_lib/notify-guard');
    const fsStore = (await resolveChatStore(
      { CHAT_ALLOW_FIRESTORE_FALLBACK: '1', FCM_SERVICE_ACCOUNT_JSON: '' },
      deps
    ))!;
    expect(await fsStore.deleteRoomCascade('room1')).toEqual(expected);
    expect(db.docs.has('rooms/room1/reports/rep-bob-1')).toBe(false);
    expect(db.docs.has('rooms/room1/reports/rep-alice')).toBe(false);
    expect(db.docs.has('rooms/room2/reports/rep-bob-2')).toBe(true);
  });

  test('listRoomsByCreatorUid: only the creator’s rooms, newest first', async () => {
    const d1 = createSqliteD1(SCHEMA);
    await seedD1Minimal(d1);
    const d1Store = new D1ChatStore(d1);
    const mine = await d1Store.listRoomsByCreatorUid('uid1');
    expect(mine.map((r: any) => r.id)).toEqual(['room2', 'room1']);
    expect((await d1Store.listRoomsByCreatorUid('uid2')).map((r: any) => r.id)).toEqual([
      'room3',
    ]);
    expect(await d1Store.listRoomsByCreatorUid('uid-nope')).toEqual([]);

    const db = newFakeDb();
    await seedFsMinimal(db);
    const kv = makeFakeKv();
    const deps: any = { ...guardDepsFor(db, kv.kv, 1780000000000) };
    const { resolveChatStore } = await import('../functions/api/_lib/notify-guard');
    const fsStore = (await resolveChatStore(
      { CHAT_ALLOW_FIRESTORE_FALLBACK: '1', FCM_SERVICE_ACCOUNT_JSON: '' },
      deps
    ))!;
    const fsMine = await fsStore.listRoomsByCreatorUid('uid1');
    expect(fsMine.map((r: any) => r.id)).toEqual(['room2', 'room1']);
    expect((await fsStore.listRoomsByCreatorUid('uid2')).map((r: any) => r.id)).toEqual([
      'room3',
    ]);
    expect(await fsStore.listRoomsByCreatorUid('uid-nope')).toEqual([]);
  });

  test('migration 0003 applies cleanly and creates idx_rooms_creator_uid', async () => {
    const sql = readFileSync(
      new URL('../migrations/0003_creator_uid_index.sql', import.meta.url),
      'utf-8'
    );
    expect(sql).toContain('idx_rooms_creator_uid');
    expect(sql).toContain('ON rooms(creator_uid)');
    const d1 = createSqliteD1(SCHEMA);
    // Apply the migration the way wrangler would: execute it verbatim.
    await d1.prepare(sql).run();
    const row = await d1
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
      .bind('idx_rooms_creator_uid')
      .first<{ name: string }>();
    expect(row?.name).toBe('idx_rooms_creator_uid');
    // Applying twice is safe (IF NOT EXISTS).
    await d1.prepare(sql).run();
  });
});
