// SPEC-D1-1.0.0 §11 — CONTRACT TESTS (the release gate): the same
// request against the Firestore reference store and the D1 store must
// produce byte-identical payloads (status + JSON). Seeded worlds are
// built identically on both sides; each side gets its own KV so the
// coarse rate limit cannot cross-contaminate.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { FirestoreChatStore } from '../functions/api/_lib/firestore-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { fetchRoomMessagesPage, handleSendMessage, handleEditMessage, handleDeleteMessage } from '../functions/api/_lib/room-messages';
import {
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

// F-QA2-1 (fix round D1-1.0.2): the local DB mirrors the migrated
// production schema — 0001 plus the 0002 messages_version column.
const SCHEMA = readFileSync(
  new URL('../migrations/0001_init.sql', import.meta.url),
  'utf-8'
) + readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8')
  + readFileSync(new URL('../migrations/0006_room_reports.sql', import.meta.url), 'utf-8');

const NOW = 1780000000000;
const ROOM = 'room1';
const TOKEN_TEXT = 'chat_contracttoken0000000000000001';
// Second bot token, scoped ONLY to room2 (S4: out-of-scope reads).
const TOKEN_TEXT2 = 'chat_contracttoken0000000000000002';

async function tokenHash(): Promise<string> {
  return sha256Hex(TOKEN_TEXT);
}

function seedFirestore(db: FakeDb, hash: string, hash2: string) {
  const put = (path: string, data: Record<string, unknown>) => {
    db.docs.set(path, data);
  };
  put('platformConfig/chatapi', {
    readApiEnabled: true,
    writeApiEnabled: true,
    webhooksEnabled: true,
  });
  put('platformConfig/developer', { uid: 'uid9' });
  put('users/uid1', {
    uid: 'uid1',
    username: 'alice',
    usernameLower: 'alice',
    displayName: 'Alice',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('users/uid2', {
    uid: 'uid2',
    username: 'bob',
    usernameLower: 'bob',
    displayName: 'Bob',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('users/uid9', {
    uid: 'uid9',
    username: 'dev',
    usernameLower: 'dev',
    displayName: 'Dev',
    isDeveloper: true,
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  // S4: a suspended member of room1 (read allowed, send blocked).
  put('users/uid3', {
    uid: 'uid3',
    username: 'carol',
    usernameLower: 'carol',
    displayName: 'Carol',
    status: 'suspended',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('users/uid3/rooms/room1', {
    roomId: 'room1',
    roomName: 'Room One',
    role: 'member',
    roomCode: '12345678',
    memberId: 'm3',
    memberName: 'Carol',
    updatedAt: new Date(1000),
  });
  put('rooms/room1', {
    name: 'Room One',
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
  put('rooms/room1/members/m3', {
    name: 'Carol',
    status: 'approved',
    roomCode: '12345678',
    isCreator: false,
    userId: 'uid3',
    proofId: 'p3',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  // S4: a TRUE empty room — exists, has its creator member, zero messages.
  put('rooms/room2', {
    name: 'Room Two',
    code: '87654321',
    creatorToken: 'tok1',
    creatorUid: 'uid1',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  put('users/uid1/rooms/room2', {
    roomId: 'room2',
    roomName: 'Room Two',
    role: 'creator',
    roomCode: '87654321',
    creatorToken: 'tok1',
    memberId: 'm4',
    memberName: 'Alice',
    updatedAt: new Date(1000),
  });
  put('rooms/room2/members/m4', {
    name: 'Alice',
    status: 'approved',
    roomCode: '87654321',
    isCreator: true,
    userId: 'uid1',
    proofId: 'initial_room_creation',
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
  put('rooms/room1/messages/msg2', {
    senderName: 'Bob',
    memberId: 'm2',
    senderUid: 'uid2',
    text: 'hi @alice',
    mentions: ['uid1'],
    roomCode: '12345678',
    ts: new Date(2000),
    viaApi: true,
  });
  put('rooms/room1/messages/msg3', {
    senderName: 'Alice',
    memberId: 'm1',
    senderUid: 'uid1',
    text: 'third',
    roomCode: '12345678',
    ts: new Date(3000),
    viaApi: true,
  });
  // A ts-less doc: the Firestore read excludes it (orderBy contract);
  // the D1 side cannot store it (ts NOT NULL) — both reads must agree.
  put('rooms/room1/messages/msg-nots', {
    senderName: 'Bob',
    memberId: 'm2',
    senderUid: 'uid2',
    text: 'no ts',
    roomCode: '12345678',
    viaApi: true,
  });
  put(`botTokens/${hash}`, {
    uid: 'uid1',
    tokenId: 'tok1',
    rooms: ['room1'],
    revoked: false,
    createdAt: new Date(1000),
    lastUsedAt: null,
  });
  // S4: second token scoped ONLY to room2.
  put(`botTokens/${hash2}`, {
    uid: 'uid1',
    tokenId: 'tok2',
    rooms: ['room2'],
    revoked: false,
    createdAt: new Date(1000),
    lastUsedAt: null,
  });
  put('users/uid1/webhooks/wh_agent1', {
    url: 'https://apps-showcase.pages.dev/api/inbox/inbox_AAAAAAAAAAAAAAAA',
    rooms: ['room1'],
    name: 'agent1',
    enabled: true,
    status: 'active',
    consecutiveFailures: 0,
    createdAt: new Date(1000),
  });
  put('webhookSecrets/wh_agent1', {
    ownerUid: 'uid1',
    secret: 'whsec_agent1-secret',
    secretHash: 'hash1',
    createdAt: new Date(1000),
  });
  put('users/uid1/botTokens/tok1', {
    name: 't1',
    rooms: ['room1'],
    tokenHash: hash,
    createdAt: new Date(1000),
    lastUsedAt: null,
    revoked: false,
  });
  put('users/uid1/botTokens/tok2', {
    name: 't2',
    rooms: ['room2'],
    tokenHash: hash2,
    createdAt: new Date(1000),
    lastUsedAt: null,
    revoked: false,
  });
}

async function seedD1(d1: ReturnType<typeof createSqliteD1>, hash: string, hash2: string) {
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
  for (const [uid, name] of [['uid1', 'alice'], ['uid2', 'bob']] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, 1000, 1000)',
      uid, name, name, name[0].toUpperCase() + name.slice(1)
    );
  }
  await run(
    "INSERT INTO users (uid, username, username_lower, display_name, is_developer, created_at, updated_at) VALUES ('uid9', 'dev', 'dev', 'Dev', 1, 1000, 1000)"
  );
  // S4: suspended member of room1.
  await run(
    "INSERT INTO users (uid, username, username_lower, display_name, status, created_at, updated_at) VALUES ('uid3', 'carol', 'carol', 'Carol', 'suspended', 1000, 1000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, member_id, member_name, updated_at) VALUES ('uid3', 'room1', 'Room One', 'member', '12345678', 'm3', 'Carol', 1000)"
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m3', 'room1', 'Carol', 'approved', '12345678', 0, 'uid3', 'p3', 1000, 1000)"
  );
  // S4: true empty room (creator member, zero messages).
  await run(
    "INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, created_at, updated_at) VALUES ('room2', 'Room Two', '87654321', 'tok1', 'uid1', 1000, 1000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, creator_token, member_id, member_name, updated_at) VALUES ('uid1', 'room2', 'Room Two', 'creator', '87654321', 'tok1', 'm4', 'Alice', 1000)"
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m4', 'room2', 'Alice', 'approved', '87654321', 1, 'uid1', 'initial_room_creation', 1000, 1000)"
  );
  await run(
    "INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, created_at, updated_at) VALUES ('room1', 'Room One', '12345678', 'tok1', 'uid1', 1000, 1000)"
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
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, room_code, ts, via_api) VALUES ('msg1', 'room1', 'Alice', 'm1', 'uid1', 'hello', '12345678', 1000, 1)"
  );
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, mentions, room_code, ts, via_api) VALUES ('msg2', 'room1', 'Bob', 'm2', 'uid2', 'hi @alice', '[\"uid1\"]', '12345678', 2000, 1)"
  );
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, room_code, ts, via_api) VALUES ('msg3', 'room1', 'Alice', 'm1', 'uid1', 'third', '12345678', 3000, 1)"
  );
  await run(
    "INSERT INTO webhooks (webhook_id, uid, url, rooms, name, enabled, status, consecutive_failures, created_at) VALUES ('wh_agent1', 'uid1', 'https://apps-showcase.pages.dev/api/inbox/inbox_AAAAAAAAAAAAAAAA', '[\"room1\"]', 'agent1', 1, 'active', 0, 1000)"
  );
  await run(
    "INSERT INTO webhook_secrets (webhook_id, owner_uid, secret, secret_hash, created_at) VALUES ('wh_agent1', 'uid1', 'whsec_agent1-secret', 'hash1', 1000)"
  );
  await run(
    'INSERT INTO bot_tokens (token_hash, token_id, uid, rooms, revoked, created_at, last_used_at) VALUES (?, ?, ?, ?, 0, 1000, NULL)',
    hash, 'tok1', 'uid1', JSON.stringify(['room1'])
  );
  // S4: second token scoped ONLY to room2.
  await run(
    'INSERT INTO bot_tokens (token_hash, token_id, uid, rooms, revoked, created_at, last_used_at) VALUES (?, ?, ?, ?, 0, 1000, NULL)',
    hash2, 'tok2', 'uid1', JSON.stringify(['room2'])
  );
  await run(
    'INSERT INTO user_bot_tokens (token_id, uid, name, rooms, token_hash, created_at, last_used_at, revoked) VALUES (?, ?, ?, ?, ?, 1000, NULL, 0)',
    'tok1', 'uid1', 't1', JSON.stringify(['room1']), hash
  );
  await run(
    'INSERT INTO user_bot_tokens (token_id, uid, name, rooms, token_hash, created_at, last_used_at, revoked) VALUES (?, ?, ?, ?, ?, 1000, NULL, 0)',
    'tok2', 'uid1', 't2', JSON.stringify(['room2']), hash2
  );
}

interface Worlds {
  fsDeps: any;
  d1Deps: any;
  fsEnv: any;
  d1Env: any;
}

async function makeWorlds(): Promise<Worlds> {
  const hash = await tokenHash();
  const hash2 = await sha256Hex(TOKEN_TEXT2);
  const db = newFakeDb();
  seedFirestore(db, hash, hash2);
  const fsKv = makeFakeKv();
  const fsDeps = guardDepsFor(db, fsKv.kv, NOW);
  const d1 = createSqliteD1(SCHEMA);
  await seedD1(d1, hash, hash2);
  const d1Kv = makeFakeKv();
  const store = new D1ChatStore(d1);
  const d1Deps = {
    store,
    kv: d1Kv.kv,
    nowMs: NOW,
    verifyIdToken: fsDeps.verifyIdToken,
  };
  return { fsDeps, d1Deps, fsEnv: { CHAT_ALLOW_FIRESTORE_FALLBACK: '1' }, d1Env: {} };
}

// Compare status + JSON payload byte-identically (key order via
// JSON.stringify of the parsed payloads).
function expectIdentical(a: any, b: any) {
  expect(a.status).toBe(b.status);
  expect(JSON.stringify(a.payload)).toBe(JSON.stringify(b.payload));
}

describe('d1 contract: room-messages read', () => {
  test('first page (limit 50) is byte-identical', async () => {
    const w = await makeWorlds();
    const fs = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM }, `Bearer ${TOKEN_TEXT}`, w.fsDeps);
    const d1 = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM }, `Bearer ${TOKEN_TEXT}`, w.d1Deps);
    expectIdentical(fs, d1);
    expect((fs.payload.messages as any[]).map((m: any) => m.id)).toEqual([
      'msg1',
      'msg2',
      'msg3',
    ]);
  });

  test('cursor page (after msg1, limit 1) is byte-identical', async () => {
    const w = await makeWorlds();
    const fs = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM, after: 'msg1', limit: 1 }, `Bearer ${TOKEN_TEXT}`, w.fsDeps);
    const d1 = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM, after: 'msg1', limit: 1 }, `Bearer ${TOKEN_TEXT}`, w.d1Deps);
    expectIdentical(fs, d1);
  });

  test('missing room is byte-identical (404)', async () => {
    const w = await makeWorlds();
    const fs = await fetchRoomMessagesPage(w.fsEnv, { roomId: 'nope' }, `Bearer ${TOKEN_TEXT}`, w.fsDeps);
    const d1 = await fetchRoomMessagesPage(w.d1Env, { roomId: 'nope' }, `Bearer ${TOKEN_TEXT}`, w.d1Deps);
    expectIdentical(fs, d1);
    expect(fs.status).toBe(404);
  });

  test('true empty room (existing, zero messages) is byte-identical (S4)', async () => {
    const w = await makeWorlds();
    // room2 exists with its creator member and no messages — a 200
    // with an empty list, not a 404.
    const fs = await fetchRoomMessagesPage(w.fsEnv, { roomId: 'room2' }, `Bearer ${'id-uid1'}`, w.fsDeps);
    const d1 = await fetchRoomMessagesPage(w.d1Env, { roomId: 'room2' }, `Bearer ${'id-uid1'}`, w.d1Deps);
    expectIdentical(fs, d1);
    expect(fs.status).toBe(200);
    expect((fs.payload as any).messages).toEqual([]);
  });

  test('out-of-scope bot token is byte-identical (403, S4)', async () => {
    const w = await makeWorlds();
    // tok2 is scoped to room2 only: reading room1 is out of scope.
    const fs = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM }, `Bearer ${TOKEN_TEXT2}`, w.fsDeps);
    const d1 = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM }, `Bearer ${TOKEN_TEXT2}`, w.d1Deps);
    expectIdentical(fs, d1);
    expect(fs.status).toBe(403);
    expect((fs.payload as any).error).toBe('هذه الغرفة خارج نطاق الرمز.');
    // The same token CAN read its own room (empty room2) — the scope
    // is the only difference. Fresh KVs: the coarse rate limit keys
    // on the caller, so a second read in the same ms would 429.
    const fs2 = await fetchRoomMessagesPage(w.fsEnv, { roomId: 'room2' }, `Bearer ${TOKEN_TEXT2}`, { ...w.fsDeps, kv: makeFakeKv().kv });
    const d12 = await fetchRoomMessagesPage(w.d1Env, { roomId: 'room2' }, `Bearer ${TOKEN_TEXT2}`, { ...w.d1Deps, kv: makeFakeKv().kv });
    expectIdentical(fs2, d12);
    expect(fs2.status).toBe(200);
  });

  test('suspended member can read but cannot send (S4)', async () => {
    const w = await makeWorlds();
    // guardDepsFor only maps uid1/uid2/uid9 — extend it for uid3.
    const verifyIdToken = async (t: string) =>
      t === 'id-uid3' ? 'uid3' : w.fsDeps.verifyIdToken(t);
    const fsDeps = { ...w.fsDeps, verifyIdToken };
    const d1Deps = { ...w.d1Deps, verifyIdToken };
    const auth = `Bearer ${'id-uid3'}`;
    // The read path has no suspension check: a suspended member
    // still reads the room.
    const fsRead = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM }, auth, fsDeps);
    const d1Read = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM }, auth, d1Deps);
    expectIdentical(fsRead, d1Read);
    expect(fsRead.status).toBe(200);
    // The write path blocks the suspended account.
    const deliverFetch = (async () => ({ ok: true, status: 200 }) as unknown) as typeof fetch;
    const fsSend = await handleSendMessage(w.fsEnv, { roomId: ROOM, text: 'hi' }, auth, { ...fsDeps, deliverFetch });
    const d1Send = await handleSendMessage(w.d1Env, { roomId: ROOM, text: 'hi' }, auth, { ...d1Deps, deliverFetch });
    expectIdentical(fsSend, d1Send);
    expect(fsSend.status).toBe(403);
    expect((fsSend.payload as any).error).toBe('الحساب موقوف حالياً.');
  });

  test('flags-off read + send are byte-identical (503, S4)', async () => {
    const w = await makeWorlds();
    // Switch both APIs off on both sides, through the stores.
    const fsStore = new FirestoreChatStore({
      fetchImpl: w.fsDeps.fetchImpl,
      accessToken: w.fsDeps.accessToken,
      projectId: w.fsDeps.projectId,
    });
    const flags = { readApiEnabled: false, writeApiEnabled: false, webhooksEnabled: true };
    await fsStore.putPlatformConfig('chatapi', flags, NOW);
    await w.d1Deps.store.putPlatformConfig('chatapi', flags, NOW);
    const fsRead = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM }, `Bearer ${TOKEN_TEXT}`, w.fsDeps);
    const d1Read = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM }, `Bearer ${TOKEN_TEXT}`, w.d1Deps);
    expectIdentical(fsRead, d1Read);
    expect(fsRead.status).toBe(503);
    expect((fsRead.payload as any).error).toBe('واجهة القراءة متوقفة حالياً.');
    const deliverFetch = (async () => ({ ok: true, status: 200 }) as unknown) as typeof fetch;
    const fsSend = await handleSendMessage(w.fsEnv, { roomId: ROOM, text: 'hi' }, `Bearer ${TOKEN_TEXT}`, { ...w.fsDeps, deliverFetch });
    const d1Send = await handleSendMessage(w.d1Env, { roomId: ROOM, text: 'hi' }, `Bearer ${TOKEN_TEXT}`, { ...w.d1Deps, deliverFetch });
    expectIdentical(fsSend, d1Send);
    expect(fsSend.status).toBe(503);
    expect((fsSend.payload as any).error).toBe('واجهة الكتابة متوقفة حالياً.');
  });

  test('a ts=0 row (migrated ts-less doc) is excluded from D1 reads, like Firestore excludes ts-less docs (S1)', async () => {
    const w = await makeWorlds();
    // The Firestore seed already carries msg-nots (no ts) and its
    // read excludes it (orderBy contract). Mirror the migration on
    // the D1 side — stored as ts=0 — and both reads must still agree.
    await w.d1Deps.store.createMessage('room1', 'msg-nots', {
      senderName: 'Bob',
      memberId: 'm2',
      senderUid: 'uid2',
      text: 'no ts',
      roomCode: '12345678',
    });
    const fs = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM }, `Bearer ${TOKEN_TEXT}`, w.fsDeps);
    const d1 = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM }, `Bearer ${TOKEN_TEXT}`, w.d1Deps);
    expectIdentical(fs, d1);
    expect((fs.payload.messages as any[]).map((m: any) => m.id)).toEqual([
      'msg1',
      'msg2',
      'msg3',
    ]);
  });

  test('bad cursor is byte-identical (400)', async () => {
    const w = await makeWorlds();
    const fs = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM, after: 'ghost' }, `Bearer ${TOKEN_TEXT}`, w.fsDeps);
    const d1 = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM, after: 'ghost' }, `Bearer ${TOKEN_TEXT}`, w.d1Deps);
    expectIdentical(fs, d1);
  });

  test('non-member id-token is byte-identical (403)', async () => {
    const w = await makeWorlds();
    const fs = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM }, 'Bearer id-uid9', w.fsDeps);
    const d1 = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM }, 'Bearer id-uid9', w.d1Deps);
    expectIdentical(fs, d1);
  });
});

describe('d1 contract: room-messages write', () => {
  test('send via bot token is byte-identical (201, same shape)', async () => {
    const w = await makeWorlds();
    // The seeded webhook would fan out over real fetch; stub delivery
    // (same stub both sides) so the test stays offline.
    const deliverFetch = (async () => ({ ok: true, status: 200 }) as unknown) as typeof fetch;
    const fs = await handleSendMessage(w.fsEnv, { roomId: ROOM, text: 'contract send' }, `Bearer ${TOKEN_TEXT}`, { ...w.fsDeps, deliverFetch });
    const d1 = await handleSendMessage(w.d1Env, { roomId: ROOM, text: 'contract send' }, `Bearer ${TOKEN_TEXT}`, { ...w.d1Deps, deliverFetch });
    // The generated message id is random per side: compare everything
    // except the id itself (and its echo in webhooks payloads).
    expect(fs.status).toBe(d1.status);
    const fMsg: any = (fs.payload as any).message;
    const dMsg: any = (d1.payload as any).message;
    expect({ ...fMsg, id: 'X' }).toEqual({ ...dMsg, id: 'X' });
    expect(JSON.stringify((fs.payload as any).webhooks)).toBe(
      JSON.stringify((d1.payload as any).webhooks)
    );
    // And the sent message reads back identically on both sides.
    const fsRead = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM, after: 'msg3' }, `Bearer ${TOKEN_TEXT}`, { ...w.fsDeps, kv: makeFakeKv().kv });
    const d1Read = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM, after: 'msg3' }, `Bearer ${TOKEN_TEXT}`, { ...w.d1Deps, kv: makeFakeKv().kv });
    expect(fsRead.status).toBe(200);
    expect(d1Read.status).toBe(200);
    expect((fsRead.payload.messages as any[]).length).toBe(1);
    expect((d1Read.payload.messages as any[]).length).toBe(1);
    expect({ ...(fsRead.payload.messages as any[])[0], id: 'X' }).toEqual({
      ...(d1Read.payload.messages as any[])[0],
      id: 'X',
    });
  });

  test('edit own message is byte-identical (200)', async () => {
    const w = await makeWorlds();
    const fs = await handleEditMessage(w.fsEnv, { roomId: ROOM, messageId: 'msg1', text: 'edited hello' }, `Bearer ${TOKEN_TEXT}`, w.fsDeps);
    const d1 = await handleEditMessage(w.d1Env, { roomId: ROOM, messageId: 'msg1', text: 'edited hello' }, `Bearer ${TOKEN_TEXT}`, w.d1Deps);
    expectIdentical(fs, d1);
  });

  test("edit another member's message is byte-identical (403)", async () => {
    const w = await makeWorlds();
    const fs = await handleEditMessage(w.fsEnv, { roomId: ROOM, messageId: 'msg2', text: 'nope' }, `Bearer ${TOKEN_TEXT}`, w.fsDeps);
    const d1 = await handleEditMessage(w.d1Env, { roomId: ROOM, messageId: 'msg2', text: 'nope' }, `Bearer ${TOKEN_TEXT}`, w.d1Deps);
    expectIdentical(fs, d1);
  });

  test('delete own message is byte-identical (200)', async () => {
    const w = await makeWorlds();
    const fs = await handleDeleteMessage(w.fsEnv, { roomId: ROOM, messageId: 'msg1' }, `Bearer ${TOKEN_TEXT}`, w.fsDeps);
    const d1 = await handleDeleteMessage(w.d1Env, { roomId: ROOM, messageId: 'msg1' }, `Bearer ${TOKEN_TEXT}`, w.d1Deps);
    expectIdentical(fs, d1);
  });
});

// --- S5/S6 contract: tokens, webhooks, notify, inbox -----------------------
import { createBotToken, revokeBotToken } from '../functions/api/bot-tokens';
import { handleCreateWebhook, handleDeleteWebhook } from '../functions/api/webhooks';
import { handleNotify } from '../functions/api/notify';
import { handleInboxRead, handleInboxReceive } from '../functions/api/_lib/inbox';
import { buildWebhookPayload, signWebhookPayload } from '../functions/api/_lib/webhook-deliver';
import { TEST_ENV } from './helpers/chatapi-fake';

const INBOX_ID = 'inbox_AAAAAAAAAAAAAAAA';
const READ_KEY = 'ibk_test-read-key-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

async function seedInboxKv(kv: any) {
  const readKeyHash = await sha256Hex(READ_KEY);
  await kv.put(
    `inbox:${INBOX_ID}`,
    JSON.stringify({ agentUid: 'uid1', readKeyHash, createdAt: new Date(NOW).toISOString() })
  );
}

describe('d1 contract: bot tokens + webhooks', () => {
  test('owner token create is byte-identical (token text masked)', async () => {
    const w = await makeWorlds();
    const fs = await createBotToken(w.fsEnv, { name: 't2', rooms: ['room1'] }, 'Bearer id-uid1', w.fsDeps);
    const d1 = await createBotToken(w.d1Env, { name: 't2', rooms: ['room1'] }, 'Bearer id-uid1', w.d1Deps);
    expect(fs.status).toBe(d1.status);
    // token text + tokenId are random per side: mask both.
    expect({ ...(fs.payload as any), token: 'X', tokenId: 'X' }).toEqual({ ...(d1.payload as any), token: 'X', tokenId: 'X' });
  });

  test('owner token revoke is byte-identical', async () => {
    const w = await makeWorlds();
    const fs = await revokeBotToken(w.fsEnv, { tokenId: 'tok1' }, 'Bearer id-uid1', w.fsDeps);
    const d1 = await revokeBotToken(w.d1Env, { tokenId: 'tok1' }, 'Bearer id-uid1', w.d1Deps);
    expectIdentical(fs, d1);
    // Reads with the revoked token now 401 on both sides.
    const fsRead = await fetchRoomMessagesPage(w.fsEnv, { roomId: ROOM }, `Bearer ${TOKEN_TEXT}`, { ...w.fsDeps, kv: makeFakeKv().kv });
    const d1Read = await fetchRoomMessagesPage(w.d1Env, { roomId: ROOM }, `Bearer ${TOKEN_TEXT}`, { ...w.d1Deps, kv: makeFakeKv().kv });
    expectIdentical(fsRead, d1Read);
  });

  test('webhook create + delete are byte-identical (fixed id/secret)', async () => {
    const w = await makeWorlds();
    const fixed = { generateId: () => 'wh_test1', generateSecret: () => 'whsec_testsecret1' };
    const fs = await handleCreateWebhook(w.fsEnv, { url: 'https://example.com/hook', rooms: ['room1'], name: 'h1' }, 'Bearer id-uid1', { ...w.fsDeps, ...fixed });
    const d1 = await handleCreateWebhook(w.d1Env, { url: 'https://example.com/hook', rooms: ['room1'], name: 'h1' }, 'Bearer id-uid1', { ...w.d1Deps, ...fixed });
    expectIdentical(fs, d1);
    const fsDel = await handleDeleteWebhook(w.fsEnv, { webhookId: 'wh_test1' }, 'Bearer id-uid1', w.fsDeps);
    const d1Del = await handleDeleteWebhook(w.d1Env, { webhookId: 'wh_test1' }, 'Bearer id-uid1', w.d1Deps);
    expectIdentical(fsDel, d1Del);
  });
});

describe('d1 contract: notify + inbox', () => {
  test('notify (author, fan-out to 1 webhook) is byte-identical', async () => {
    const w = await makeWorlds();
    const deliverFetch = (async () => ({ ok: true, status: 200 }) as unknown) as typeof fetch;
    const fs = await handleNotify(w.fsEnv, { roomId: ROOM, messageId: 'msg1' }, 'Bearer id-uid1', { ...w.fsDeps, deliverFetch });
    const d1 = await handleNotify(w.d1Env, { roomId: ROOM, messageId: 'msg1' }, 'Bearer id-uid1', { ...w.d1Deps, deliverFetch });
    expectIdentical(fs, d1);
  });

  test('inbox receive + read are byte-identical', async () => {
    const w = await makeWorlds();
    await seedInboxKv(w.fsDeps.kv);
    await seedInboxKv(w.d1Deps.kv);
    const body = JSON.stringify(
      buildWebhookPayload(ROOM, 'Room One', { id: 'msg1', senderName: 'Alice', text: 'hello' }, NOW)
    );
    const sig = await signWebhookPayload('whsec_agent1-secret', body);
    const fsRecv = await handleInboxReceive(TEST_ENV, INBOX_ID, body, sig, 'message.created', { ...w.fsDeps, nowMs: NOW });
    const d1Recv = await handleInboxReceive(TEST_ENV, INBOX_ID, body, sig, 'message.created', { ...w.d1Deps, nowMs: NOW });
    expectIdentical(fsRecv, d1Recv);
    const fsRead = await handleInboxRead(TEST_ENV, INBOX_ID, READ_KEY, { ...w.fsDeps, nowMs: NOW });
    const d1Read = await handleInboxRead(TEST_ENV, INBOX_ID, READ_KEY, { ...w.d1Deps, nowMs: NOW });
    expectIdentical(fsRead, d1Read);
  });
});
