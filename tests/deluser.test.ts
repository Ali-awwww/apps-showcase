// SPEC-DELUSER-1.0.0 §7.1 — delete-button server contract tests (TDD RED
// first). Drives deleteDevUser directly (same pattern as
// tests/d1-new-endpoints.test.ts), against BOTH stores: the Firestore
// reference store (FakeDb) and the D1 store (local sqlite shim).
// Every case asserts status AND payload AND resulting store state.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256Hex, resolveChatStore } from '../functions/api/_lib/notify-guard';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { deleteDevUser } from '../functions/api/_lib/dev-api';
import {
  guardDepsFor,
  newFakeDb,
  makeFakeFetch,
  makeFakeKv,
  TEST_ENV,
  type FakeDb,
} from './helpers/chatapi-fake';

// F-QA2-1: the local DB mirrors the migrated production schema — 0001
// plus the 0002 messages_version column, the 0003 creator index, and
// the 0004 push tables (deleteUserCascade purges those rows too).
const SCHEMA = readFileSync(
  new URL('../migrations/0001_init.sql', import.meta.url),
  'utf-8'
) + readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8')
  + readFileSync(new URL('../migrations/0003_creator_uid_index.sql', import.meta.url), 'utf-8')
  + readFileSync(new URL('../migrations/0004_push_subscriptions.sql', import.meta.url), 'utf-8')
  + readFileSync(new URL('../migrations/0006_room_reports.sql', import.meta.url), 'utf-8');

const NOW = 1780000000000;
const DEV_UID = 'uid9';
const TARGET_UID = 'uid2';
const CREATOR_UID = 'uid1';

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1',
    'id-uid2': 'uid2',
    'id-uid3': 'uid3',
    'id-uid4': 'uid4',
    'id-uid9': 'uid9',
  };
  return Promise.resolve(map[t] ?? null);
}

type AuthMode = 'ok' | 'not-found' | 'server-error';

interface AuthCall {
  url: string;
  method: string;
  body: any;
  auth: string | null;
}

// Identity Toolkit + OAuth2 mock. Anything else delegates to the
// Firestore fake (so the Firestore world keeps working through the
// same fetchImpl seam the service-account code uses).
function makeAuthFetch(db: FakeDb, mode: { value: AuthMode }) {
  const calls: AuthCall[] = [];
  const fake = makeFakeFetch(db);
  const fetchImpl = async (url: string, init?: any): Promise<any> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: any = null;
    try {
      body = init?.body ? JSON.parse(String(init.body)) : null;
    } catch {
      body = null;
    }
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (typeof url === 'string' && url.includes('oauth2.googleapis.com/token')) {
      calls.push({ url, method, body, auth: null });
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'sa-access-token', token_type: 'Bearer', expires_in: 3600 }),
      };
    }
    if (typeof url === 'string' && url.includes('identitytoolkit.googleapis.com')) {
      calls.push({
        url,
        method,
        body,
        auth: typeof headers.Authorization === 'string' ? headers.Authorization : null,
      });
      if (mode.value === 'ok') {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (mode.value === 'not-found') {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: { code: 400, message: 'USER_NOT_FOUND' } }),
        };
      }
      return {
        ok: false,
        status: 500,
        json: async () => ({ error: { code: 500, message: 'INTERNAL' } }),
      };
    }
    return fake(url, init);
  };
  return { fetchImpl, calls };
}

function itkCalls(calls: AuthCall[]) {
  return calls.filter((c) => c.url.includes('identitytoolkit.googleapis.com'));
}

async function seedFirestore(db: FakeDb, hash1: string, hash2: string) {
  const put = (path: string, data: Record<string, unknown>) => {
    db.docs.set(path, data);
  };
  put('platformConfig/chatapi', {
    readApiEnabled: true,
    writeApiEnabled: true,
    webhooksEnabled: true,
  });
  put('platformConfig/developer', { uid: DEV_UID });
  for (const [uid, name, extra] of [
    ['uid1', 'alice', {}],
    ['uid2', 'bob', {}],
    ['uid3', 'charlie', { status: 'suspended' }],
    // uid4 carries the isDeveloper flag but is NOT the config uid: the
    // developer-target refusal must fire on the flag alone (§3.5).
    ['uid4', 'dave', { isDeveloper: true }],
    ['uid9', 'dev', { isDeveloper: true }],
  ] as const) {
    put(`users/${uid}`, {
      uid,
      username: name,
      usernameLower: name,
      displayName: name[0].toUpperCase() + name.slice(1),
      ...extra,
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });
  }
  for (const [id, name, code, ts] of [
    ['room1', 'Room One', '12345678', 1000],
    ['roomA', '100% Club', '00000001', 3000],
    ['roomB', '100X Club', '00000002', 2000],
    ['roomC', 'a_b', '00000003', 2500],
    ['roomD', 'axb', '00000004', 1500],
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
    put(`roomSearch/${id}`, {
      name,
      description: 'desc',
      createdAt: new Date(ts),
      updatedAt: new Date(ts),
    });
  }
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'bob'],
    ['uid3', 'charlie'],
    ['uid4', 'dave'],
    ['uid9', 'dev'],
  ] as const) {
    put(`usernames/${await sha256Hex(name)}`, { uid, username: name });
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
  put('users/uid2/rooms/room2', {
    roomId: 'room2',
    roomName: 'Room Two',
    role: 'pending',
    roomCode: '12345679',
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
  put('rooms/room1/messages/msg2', {
    senderName: 'Bob',
    memberId: 'm2',
    senderUid: 'uid2',
    text: 'Bob here',
    roomCode: '12345678',
    ts: new Date(1001),
    viaApi: true,
  });
  // Alice's reply TO bob's message: it survives the delete, its quote
  // target does not (the renderer drops the quote block, RoomPage
  // renders only when the target resolves).
  put('rooms/room1/messages/msg3', {
    senderName: 'Alice',
    memberId: 'm1',
    senderUid: 'uid1',
    text: 'reply to Bob',
    replyToMessageId: 'msg2',
    roomCode: '12345678',
    ts: new Date(1002),
    viaApi: true,
  });
  // Bot-token pairs: uid1 owns tok1, the target uid2 owns tok2.
  put(`botTokens/${hash1}`, {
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
    tokenHash: hash1,
    createdAt: new Date(1000),
    lastUsedAt: null,
    revoked: false,
  });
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
  // Webhook pair for the target only.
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
  // Presence + icon claim + pending join request for the target.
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
  // Kept rows: the approve decision + member history for the target.
  put('rooms/room2/decisions/req1', {
    uid: 'uid2',
    name: 'Bob',
    status: 'approved',
    memberId: 'm2',
    proofId: 'p1',
    ts: new Date(1000),
  });
  put('rooms/room2/memberHistory/h1', {
    memberId: 'm2',
    memberName: 'Bob',
    eventType: 'joined',
    roomCode: '12345679',
    proofId: 'p1',
    ts: new Date(1000),
  });
}

async function seedD1(d1: ReturnType<typeof createSqliteD1>, hash1: string, hash2: string) {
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
  for (const [uid, name, dev, status] of [
    ['uid1', 'alice', 0, null],
    ['uid2', 'bob', 0, null],
    ['uid3', 'charlie', 0, 'suspended'],
    ['uid4', 'dave', 1, null],
    ['uid9', 'dev', 1, null],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1000, 1000)',
      uid, name, name, name[0].toUpperCase() + name.slice(1), dev, status
    );
  }
  for (const [id, name, code, ts] of [
    ['room1', 'Room One', '12345678', 1000],
    ['roomA', '100% Club', '00000001', 3000],
    ['roomB', '100X Club', '00000002', 2000],
    ['roomC', 'a_b', '00000003', 2500],
    ['roomD', 'axb', '00000004', 1500],
    ['room2', 'Room Two', '12345679', 4000],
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
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, member_name, updated_at) VALUES ('uid2', 'room2', 'Room Two', 'pending', '12345679', 'Bob', 1000)"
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
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, room_code, ts, via_api) VALUES ('msg2', 'room1', 'Bob', 'm2', 'uid2', 'Bob here', '12345678', 1001, 1)"
  );
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, reply_to_message_id, room_code, ts, via_api) VALUES ('msg3', 'room1', 'Alice', 'm1', 'uid1', 'reply to Bob', 'msg2', '12345678', 1002, 1)"
  );
  await run(
    'INSERT INTO bot_tokens (token_hash, token_id, uid, rooms, revoked, created_at, last_used_at) VALUES (?, ?, ?, ?, 0, 1000, NULL)',
    hash1, 'tok1', 'uid1', JSON.stringify(['room1'])
  );
  await run(
    'INSERT INTO user_bot_tokens (token_id, uid, name, rooms, token_hash, created_at, last_used_at, revoked) VALUES (?, ?, ?, ?, ?, 1000, NULL, 0)',
    'tok1', 'uid1', 't1', JSON.stringify(['room1']), hash1
  );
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
  await run(
    "INSERT INTO presence (room_id, member_id, uid, name, is_creator, is_online, room_code, last_seen) VALUES ('room1', 'm2', 'uid2', 'Bob', 0, 1, '12345678', 1000)"
  );
  await run(
    "INSERT INTO icon_claims (room_id, icon_id, member_id, user_id, created_at) VALUES ('room1', 'icon1', 'm2', 'uid2', 1000)"
  );
  await run(
    "INSERT INTO join_requests (request_id, room_id, name, room_code, uid, created_at) VALUES ('req1', 'room2', 'Bob', '12345679', 'uid2', 1000)"
  );
  await run(
    "INSERT INTO decisions (request_id, room_id, name, status, uid, proof_id, ts) VALUES ('req1', 'room2', 'Bob', 'approved', 'uid2', 'p1', 1000)"
  );
  await run(
    "INSERT INTO member_history (history_id, room_id, member_id, member_name, event_type, room_code, proof_id, ts) VALUES ('h1', 'room2', 'm2', 'Bob', 'joined', '12345679', 'p1', 1000)"
  );
}

interface Worlds {
  fsEnv: Record<string, string>;
  d1Env: Record<string, string>;
  fsDeps: any;
  d1Deps: any;
  fsDb: FakeDb;
  d1: ReturnType<typeof createSqliteD1>;
  fsAuth: { fetchImpl: any; calls: AuthCall[] };
  d1Auth: { fetchImpl: any; calls: AuthCall[] };
  authMode: { value: AuthMode };
  hash1: string;
  hash2: string;
}

async function makeWorlds(opts?: {
  authMode?: AuthMode;
  room3ByUid2?: boolean;
  stripDevFlag?: boolean;
  noServiceAccount?: boolean;
}): Promise<Worlds> {
  const hash1 = await sha256Hex('chat_contracttoken0000000000000001');
  const hash2 = await sha256Hex('chat_contracttoken0000000000000002');
  const authMode: { value: AuthMode } = { value: opts?.authMode ?? 'ok' };
  const db = newFakeDb();
  await seedFirestore(db, hash1, hash2);
  const fsKv = makeFakeKv();
  const fsAuth = makeAuthFetch(db, authMode);
  const fsDeps: any = {
    ...guardDepsFor(db, fsKv.kv, NOW),
    verifyIdToken,
    fetchImpl: fsAuth.fetchImpl,
    signJwt: async () => 'fake-signature',
  };
  const d1 = createSqliteD1(SCHEMA);
  await seedD1(d1, hash1, hash2);
  const d1Kv = makeFakeKv();
  const d1Auth = makeAuthFetch(db, authMode);
  const d1Store = new D1ChatStore(d1);
  const d1Deps: any = {
    store: d1Store,
    kv: d1Kv.kv,
    nowMs: NOW,
    verifyIdToken,
    fetchImpl: d1Auth.fetchImpl,
    signJwt: async () => 'fake-signature',
  };
  if (opts?.room3ByUid2) {
    db.docs.set('rooms/room3', {
      name: 'Room Three',
      description: 'desc',
      code: '12345680',
      creatorToken: 'tok1',
      creatorUid: 'uid2',
      createdAt: new Date(5000),
      updatedAt: new Date(5000),
    });
    await d1
      .prepare(
        'INSERT INTO rooms (room_id, name, description, code, creator_token, creator_uid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind('room3', 'Room Three', 'desc', '12345680', 'tok1', 'uid2', 5000, 5000)
      .run();
  }
  if (opts?.stripDevFlag) {
    const dev = db.docs.get('users/uid9')!;
    delete (dev as Record<string, unknown>).isDeveloper;
    await d1
      .prepare('UPDATE users SET is_developer = 0 WHERE uid = ?')
      .bind('uid9')
      .run();
  }
  const saEnv: Record<string, string> = opts?.noServiceAccount
    ? {}
    : { FCM_SERVICE_ACCOUNT_JSON: TEST_ENV.FCM_SERVICE_ACCOUNT_JSON };
  const fsEnv: Record<string, string> = {
    CHAT_ALLOW_FIRESTORE_FALLBACK: '1',
    ...saEnv,
  };
  const d1Env: Record<string, string> = { ...saEnv };
  return { fsEnv, d1Env, fsDeps, d1Deps, fsDb: db, d1, fsAuth, d1Auth, authMode, hash1, hash2 };
}

function maskLogId(res: { status: number; payload: Record<string, unknown> }) {
  const p = { ...(res.payload as Record<string, unknown>) };
  if ('logId' in p) p.logId = 'X';
  return { status: res.status, payload: p };
}

const DEV_AUTH = 'Bearer id-uid9';

describe('SPEC-DELUSER §7.1: deleteDevUser contract', () => {
  test('1. happy path: 200, exact counts, rows gone, username freed, Auth called once', async () => {
    const w = await makeWorlds();
    const fsStore = await resolveChatStore(w.fsEnv, w.fsDeps);
    const d1Store = new D1ChatStore(w.d1);
    const fsRes = await deleteDevUser(w.fsEnv, TARGET_UID, DEV_AUTH, w.fsDeps);
    const d1Res = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(fsRes.status).toBe(200);
    expect(d1Res.status).toBe(200);
    expect(maskLogId(fsRes)).toEqual(maskLogId(d1Res));
    const p = d1Res.payload as Record<string, unknown>;
    expect(p.ok).toBe(true);
    expect(p.deleted).toBe(true);
    expect(p.uid).toBe(TARGET_UID);
    expect(p.username).toBe('bob');
    expect(p.authDeleted).toBe(true);
    expect(p.counts).toEqual({
      users: 1,
      usernames: 1,
      userRooms: 2,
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
      reports: 0,
    });
    // One Identity Toolkit call per world, with the right body + token.
    for (const auth of [w.fsAuth, w.d1Auth]) {
      const calls = itkCalls(auth.calls);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain('/accounts:delete');
      expect(calls[0].body).toEqual({ localId: TARGET_UID });
      expect(calls[0].auth).toBe('Bearer sa-access-token');
    }
    // Store state, both stores.
    for (const store of [fsStore!, d1Store]) {
      expect(await store.getUser(TARGET_UID)).toBeNull();
      expect(await store.getUsernameClaim(await sha256Hex('bob'))).toBeNull();
      expect(await store.listUserRooms(TARGET_UID)).toEqual([]);
      expect(await store.findRoomMemberByUser('room1', TARGET_UID)).toBeNull();
      expect(await store.getBotTokenByHash(w.hash2)).toBeNull();
      expect(await store.getUserBotToken(TARGET_UID, 'tok2')).toBeNull();
      expect(await store.listUserWebhooks(TARGET_UID)).toEqual([]);
      expect(await store.getWebhookSecret('wh2')).toBeNull();
      // Gone (SPEC-DELUSER-ROOMS §B2 — «كأن لم يستخدم»): the target's
      // messages, decision and member history are deleted too.
      const msgs = await store.listRoomMessages('room1', 100);
      expect(msgs.map((m: any) => m.id)).not.toContain('msg2');
      // The reply to the deleted message survives, and its quote
      // target is gone (the renderer drops the quote block).
      expect(msgs.map((m: any) => m.id).sort()).toEqual(['msg1', 'msg3']);
      const reply = msgs.find((m: any) => m.id === 'msg3')!;
      expect((reply as any).data.replyToMessageId).toBe('msg2');
      expect(msgs.find((m: any) => m.id === 'msg2')).toBeUndefined();
      expect(await store.getDecision('room2', 'req1')).toBeNull();
      // Blast radius: uid1 untouched.
      expect(await store.getUser('uid1')).not.toBeNull();
      expect(await store.getUsernameClaim(await sha256Hex('alice'))).not.toBeNull();
      expect(await store.getBotTokenByHash(w.hash1)).not.toBeNull();
      // The سند leak test: re-claiming the freed name returns 'ok'.
      const reclaim = await store.claimUsernameBundle(
        await sha256Hex('bob'),
        { uid: 'uid-new', username: 'bob', createdAt: new Date(1000) },
        'uid-new',
        {
          username: 'bob',
          usernameLower: 'bob',
          displayName: 'Bob',
          createdAt: new Date(1000),
          updatedAt: new Date(1000),
        }
      );
      expect(reclaim).toBe('ok');
    }
    // The target's message, decision and member history are gone on
    // both stores (D1 raw read; FS fake-doc read).
    const msgs = await new D1ChatStore(w.d1).listRoomMessages('room1', 100);
    expect(msgs.map((m: any) => m.id)).not.toContain('msg2');
    expect(msgs.map((m: any) => m.id).sort()).toEqual(['msg1', 'msg3']);
    expect(w.fsDb.docs.has('rooms/room1/messages/msg2')).toBe(false);
    expect(w.fsDb.docs.has('rooms/room1/messages/msg3')).toBe(true);
    expect(w.fsDb.docs.has('rooms/room2/decisions/req1')).toBe(false);
    expect(w.fsDb.docs.has('rooms/room2/memberHistory/h1')).toBe(false);
    const h = await w.d1
      .prepare('SELECT COUNT(*) AS n FROM member_history WHERE history_id = ?')
      .bind('h1')
      .first<{ n: number }>();
    expect(h?.n).toBe(0);
    const dec = await w.d1
      .prepare('SELECT COUNT(*) AS n FROM decisions WHERE request_id = ?')
      .bind('req1')
      .first<{ n: number }>();
    expect(dec?.n).toBe(0);
  });

  test('2. creator-block: 409 names the rooms, nothing deleted, Auth never called', async () => {
    const w = await makeWorlds();
    const fsStore = await resolveChatStore(w.fsEnv, w.fsDeps);
    const d1Store = new D1ChatStore(w.d1);
    const fsRes = await deleteDevUser(w.fsEnv, CREATOR_UID, DEV_AUTH, w.fsDeps);
    const d1Res = await deleteDevUser(w.d1Env, CREATOR_UID, DEV_AUTH, w.d1Deps);
    expect(fsRes.status).toBe(409);
    expect(d1Res.status).toBe(409);
    expect(maskLogId(fsRes)).toEqual(maskLogId(d1Res));
    const err = String((d1Res.payload as Record<string, unknown>).error);
    // 6 rooms created, cap 5 names + «و1 غرف أخرى»; the oldest
    // ('Room One') is the one left out.
    for (const name of ['Room Two', '100% Club', 'a_b', '100X Club', 'axb']) {
      expect(err).toContain(name);
    }
    expect(err).toContain('و1 غرف أخرى');
    expect(err).not.toContain('Room One');
    expect((d1Res.payload as Record<string, unknown>).rooms).toHaveLength(5);
    for (const auth of [w.fsAuth, w.d1Auth]) {
      expect(itkCalls(auth.calls)).toHaveLength(0);
    }
    for (const store of [fsStore!, d1Store]) {
      expect(await store.getUser(CREATOR_UID)).not.toBeNull();
      expect(await store.getUsernameClaim(await sha256Hex('alice'))).not.toBeNull();
      expect(await store.listUserRooms(CREATOR_UID)).not.toEqual([]);
    }
  });

  test('2b. creator-block with one room names it, no overflow suffix', async () => {
    const w = await makeWorlds({ room3ByUid2: true });
    const res = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(res.status).toBe(409);
    const err = String((res.payload as Record<string, unknown>).error);
    expect(err).toContain('Room Three');
    expect(err).not.toContain('غرف أخرى');
    expect(itkCalls(w.d1Auth.calls)).toHaveLength(0);
    expect(await new D1ChatStore(w.d1).getUser(TARGET_UID)).not.toBeNull();
  });

  test('3. self-delete: 403, nothing deleted, Auth never called', async () => {
    const w = await makeWorlds();
    const res = await deleteDevUser(w.d1Env, DEV_UID, DEV_AUTH, w.d1Deps);
    expect(res.status).toBe(403);
    expect(String((res.payload as Record<string, unknown>).error)).toContain(
      'لا يمكن حذف حسابك الخاص.'
    );
    expect(itkCalls(w.d1Auth.calls)).toHaveLength(0);
    expect(await new D1ChatStore(w.d1).getUser(DEV_UID)).not.toBeNull();
  });

  test('4. developer target: 403 on the flag alone; config-uid belt-and-braces', async () => {
    const w = await makeWorlds();
    // uid4 has isDeveloper: true but is NOT the config uid.
    const res = await deleteDevUser(w.d1Env, 'uid4', DEV_AUTH, w.d1Deps);
    expect(res.status).toBe(403);
    expect(String((res.payload as Record<string, unknown>).error)).toContain(
      'لا يمكن حذف حساب المطوّر.'
    );
    expect(itkCalls(w.d1Auth.calls)).toHaveLength(0);
    expect(await new D1ChatStore(w.d1).getUser('uid4')).not.toBeNull();
    // Belt and braces: the config uid itself, with the flag stripped
    // from its row, is still refused (here the caller check fires
    // first — the 403 outcome is what the contract pins).
    const w2 = await makeWorlds({ stripDevFlag: true });
    const res2 = await deleteDevUser(w2.d1Env, DEV_UID, DEV_AUTH, w2.d1Deps);
    expect(res2.status).toBe(403);
    expect(itkCalls(w2.d1Auth.calls)).toHaveLength(0);
  });

  test('5. non-developer caller: 403 before any target lookup (no existence leak)', async () => {
    const w = await makeWorlds();
    const res = await deleteDevUser(w.d1Env, TARGET_UID, 'Bearer id-uid1', w.d1Deps);
    expect(res.status).toBe(403);
    expect(itkCalls(w.d1Auth.calls)).toHaveLength(0);
    expect(await new D1ChatStore(w.d1).getUser(TARGET_UID)).not.toBeNull();
    // Target missing too — still 403, never 404.
    const res2 = await deleteDevUser(w.d1Env, 'uid-nope', 'Bearer id-uid1', w.d1Deps);
    expect(res2.status).toBe(403);
  });

  test('6. no token / chat_ token: 401, nothing deleted', async () => {
    const w = await makeWorlds();
    expect((await deleteDevUser(w.d1Env, TARGET_UID, null, w.d1Deps)).status).toBe(401);
    expect(
      (await deleteDevUser(w.d1Env, TARGET_UID, 'Bearer chat_abc123', w.d1Deps)).status
    ).toBe(401);
    expect(itkCalls(w.d1Auth.calls)).toHaveLength(0);
    expect(await new D1ChatStore(w.d1).getUser(TARGET_UID)).not.toBeNull();
  });

  test('7. missing target (first attempt): 404, Auth never called', async () => {
    const w = await makeWorlds();
    const res = await deleteDevUser(w.d1Env, 'uid-nope', DEV_AUTH, w.d1Deps);
    expect(res.status).toBe(404);
    expect(String((res.payload as Record<string, unknown>).error)).toContain(
      'الحساب غير موجود.'
    );
    expect(itkCalls(w.d1Auth.calls)).toHaveLength(0);
  });

  test('8. suspended target is deletable: 200', async () => {
    const w = await makeWorlds();
    const res = await deleteDevUser(w.d1Env, 'uid3', DEV_AUTH, w.d1Deps);
    expect(res.status).toBe(200);
    expect((res.payload as Record<string, unknown>).authDeleted).toBe(true);
    expect((res.payload as Record<string, unknown>).counts).toEqual({
      users: 1,
      usernames: 1,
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
    });
    const store = new D1ChatStore(w.d1);
    expect(await store.getUser('uid3')).toBeNull();
    expect(await store.getUsernameClaim(await sha256Hex('charlie'))).toBeNull();
  });

  test('9. partial — Auth fails after D1 succeeds: 502 + retry recovers to 200', async () => {
    const w = await makeWorlds({ authMode: 'server-error' });
    const first = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(first.status).toBe(502);
    const partial = (first.payload as Record<string, unknown>).partial as Record<
      string,
      unknown
    >;
    expect(partial.d1Deleted).toBe(true);
    expect(partial.authDeleted).toBe(false);
    expect(partial.uid).toBe(TARGET_UID);
    const store = new D1ChatStore(w.d1);
    expect(await store.getUser(TARGET_UID)).toBeNull();
    const logs = await store.listDeveloperLogs(100);
    expect(
      logs.some((l: any) => l.data.action === 'dev-user-delete-partial')
    ).toBe(true);
    // Retry with Auth healthy now: no 404, 200 with alreadyDeleted.
    w.authMode.value = 'ok';
    const retry = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(retry.status).toBe(200);
    const rp = retry.payload as Record<string, unknown>;
    expect(rp.alreadyDeleted).toBe(true);
    expect(rp.authDeleted).toBe(true);
    expect(rp.d1Deleted).toBe(false);
    expect(rp.username).toBe('bob');
    expect(rp.counts).toEqual({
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
    });
    const logs2 = await store.listDeveloperLogs(100);
    expect(
      logs2.some((l: any) => l.data.action === 'dev-user-deleted')
    ).toBe(true);
  });

  test('10. partial — Auth user already gone: USER_NOT_FOUND maps to 200', async () => {
    const w = await makeWorlds({ authMode: 'not-found' });
    const res = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(res.status).toBe(200);
    expect((res.payload as Record<string, unknown>).authDeleted).toBe(true);
    expect(await new D1ChatStore(w.d1).getUser(TARGET_UID)).toBeNull();
  });

  test('11. service account unconfigured: 503, NOTHING deleted (fail closed)', async () => {
    const w = await makeWorlds({ noServiceAccount: true });
    const fsRes = await deleteDevUser(w.fsEnv, TARGET_UID, DEV_AUTH, w.fsDeps);
    const d1Res = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(fsRes.status).toBe(503);
    expect(d1Res.status).toBe(503);
    for (const auth of [w.fsAuth, w.d1Auth]) {
      expect(itkCalls(auth.calls)).toHaveLength(0);
    }
    const d1Store = new D1ChatStore(w.d1);
    expect(await d1Store.getUser(TARGET_UID)).not.toBeNull();
    expect(await d1Store.getUsernameClaim(await sha256Hex('bob'))).not.toBeNull();
    expect(await d1Store.listUserRooms(TARGET_UID)).not.toEqual([]);
  });

  // REWRITTEN (SPEC-DELUSER-ROOMS §B2, Ali's «كأن لم يستخدم»): the old
  // test 12 pinned "messages kept". The decision is reversed — the
  // target's messages are now DELETED, replies to them survive without
  // a quote target, and other users' messages are untouched.
  test('12. messages gone: the target’s room_messages are deleted, replies to them render without a quote block, other users’ messages untouched', async () => {
    const w = await makeWorlds();
    const res = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(res.status).toBe(200);
    const store = new D1ChatStore(w.d1);
    const msgs = await store.listRoomMessages('room1', 100);
    // The target's message is gone entirely.
    expect(msgs.find((m: any) => m.id === 'msg2')).toBeUndefined();
    // Alice's messages are untouched — including her reply, whose
    // quote target (msg2) no longer resolves, so the renderer drops
    // the quote block (RoomPage renders it only when the target is
    // found in messagesById).
    const kept = msgs.filter((m: any) => ['msg1', 'msg3'].includes(m.id));
    expect(kept).toHaveLength(2);
    expect((kept.find((m: any) => m.id === 'msg3') as any).data.replyToMessageId).toBe('msg2');
    expect(await store.getMessage('room1', 'msg2')).toBeNull();
    // Decisions + member history for the target are gone too.
    expect(await store.getDecision('room2', 'req1')).toBeNull();
    const h = await w.d1
      .prepare('SELECT COUNT(*) AS n FROM member_history WHERE history_id = ?')
      .bind('h1')
      .first<{ n: number }>();
    expect(h?.n).toBe(0);
    // The audit entry is KEPT (deliberate — §B3).
    const logs = await store.listDeveloperLogs(100);
    expect(
      logs.some((l: any) => l.data.action === 'dev-user-deleted')
    ).toBe(true);
  });

  test('14. per-room maintenance: a room whose latest message was the target’s no longer shows it as latest', async () => {
    const w = await makeWorlds();
    // The room-latest pointer says msg2 (bob's) is the latest.
    for (const kv of [w.fsDeps.kv, w.d1Deps.kv]) {
      await kv.put(
        'room-latest:room1',
        JSON.stringify({ messageId: 'msg2', ts: 1001 })
      );
    }
    const fsRes = await deleteDevUser(w.fsEnv, TARGET_UID, DEV_AUTH, w.fsDeps);
    const d1Res = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(fsRes.status).toBe(200);
    expect(d1Res.status).toBe(200);
    // The dangling pointer is cleared on both sides.
    expect(await w.fsDeps.kv.get('room-latest:room1')).toBeNull();
    expect(await w.d1Deps.kv.get('room-latest:room1')).toBeNull();
    // messagesVersion bumped on D1 (the Firestore store carries no
    // messagesVersion by design — its bump is a documented no-op).
    const d1Store = new D1ChatStore(w.d1);
    expect((await d1Store.getRoom('room1'))!.data.messagesVersion).toBe(1);
  });

  test('15. per-room maintenance: a pointer to another user’s message survives, version still bumps', async () => {
    const w = await makeWorlds();
    for (const kv of [w.fsDeps.kv, w.d1Deps.kv]) {
      await kv.put(
        'room-latest:room1',
        JSON.stringify({ messageId: 'msg1', ts: 1000 })
      );
    }
    const res = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(res.status).toBe(200);
    // msg1 is alice's — the pointer still names a live message.
    expect(await w.d1Deps.kv.get('room-latest:room1')).toBe(
      JSON.stringify({ messageId: 'msg1', ts: 1000 })
    );
    // The room was still affected (bob had a message in it).
    const d1Store = new D1ChatStore(w.d1);
    expect((await d1Store.getRoom('room1'))!.data.messagesVersion).toBe(1);
  });

  test('13. audit: a successful delete logs dev-user-deleted with caller + target', async () => {
    const w = await makeWorlds();
    const res = await deleteDevUser(w.d1Env, TARGET_UID, DEV_AUTH, w.d1Deps);
    expect(res.status).toBe(200);
    const store = new D1ChatStore(w.d1);
    const logs = await store.listDeveloperLogs(100);
    const entry = logs.find((l: any) => l.data.action === 'dev-user-deleted');
    expect(entry == null).toBe(false);
    expect((entry as any).data.developerUid).toBe(DEV_UID);
    expect((entry as any).data.targetId).toBe(TARGET_UID);
    expect((entry as any).data.targetLabel).toBe('bob');
    expect((res.payload as Record<string, unknown>).logId).toBe(
      (entry as any).id
    );
  });
});
