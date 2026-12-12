// SPEC-LAUNCH-ITEM3 §6 — self-service account delete contract (TDD RED
// first). Drives deleteOwnAccount directly (same pattern as
// tests/deluser.test.ts), against BOTH stores: the Firestore reference
// store (FakeDb) and the D1 store (local sqlite shim). Every case
// asserts status AND payload AND resulting store state.
//
// The endpoint reuses the developer delete pipeline
// (SPEC-DELUSER-1.0.0): creator-block, service-account precondition,
// D1 cascade, per-room maintenance, Firebase Auth delete, audit log.
// The difference is the caller: the user deletes THEMSELVES, so the
// target uid comes from the verified ID token, never from the path.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256Hex, resolveChatStore } from '../functions/api/_lib/notify-guard';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { deleteOwnAccount } from '../functions/api/_lib/account-api';
import {
  guardDepsFor,
  newFakeDb,
  makeFakeFetch,
  makeFakeKv,
  TEST_ENV,
  type FakeDb,
} from './helpers/chatapi-fake';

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

// Fresh sign-in (auth_time = NOW) so the re-auth gate passes; the
// stale/missing cases live in tests/defects4.test.ts.
async function verifyIdTokenClaims(t: string) {
  const uid = await verifyIdToken(t);
  return uid ? { uid, authTimeSec: Math.floor(NOW / 1000) } : null;
}

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1',
    'id-uid2': 'uid2',
    'id-uid3': 'uid3',
    'id-uid4': 'uid4',
    'id-uid9': 'uid9',
    'id-uidX': 'uidX',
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

// Identity Toolkit + OAuth2 mock (same as tests/deluser.test.ts).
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
    secret: 'test-secret-value',
    secretHash: 'h',
    createdAt: new Date(1000),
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
    verifyIdTokenClaims,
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
    verifyIdTokenClaims,
    fetchImpl: d1Auth.fetchImpl,
    signJwt: async () => 'fake-signature',
  };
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

const BOB_AUTH = 'Bearer ' + 'id-uid2';
const ALICE_AUTH = 'Bearer ' + 'id-uid1';
const DEV_AUTH = 'Bearer ' + 'id-uid9';
const CHARLIE_AUTH = 'Bearer ' + 'id-uid3';
const UNKNOWN_AUTH = 'Bearer ' + 'id-uidX';

describe('SPEC-LAUNCH-ITEM3 §6: deleteOwnAccount contract', () => {
  test('1. happy path: 200, exact counts, rows gone, username freed, Auth called once', async () => {
    const w = await makeWorlds();
    const fsStore = await resolveChatStore(w.fsEnv, w.fsDeps);
    const d1Store = new D1ChatStore(w.d1);
    const fsRes = await deleteOwnAccount(w.fsEnv, BOB_AUTH, w.fsDeps);
    const d1Res = await deleteOwnAccount(w.d1Env, BOB_AUTH, w.d1Deps);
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
    for (const auth of [w.fsAuth, w.d1Auth]) {
      const calls = itkCalls(auth.calls);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toContain('/accounts:delete');
      expect(calls[0].body).toEqual({ localId: TARGET_UID });
      expect(calls[0].auth).toBe('Bearer ' + 'sa-access-token');
    }
    for (const store of [fsStore!, d1Store]) {
      expect(await store.getUser(TARGET_UID)).toBeNull();
      expect(await store.getUsernameClaim(await sha256Hex('bob'))).toBeNull();
      expect(await store.listUserRooms(TARGET_UID)).toEqual([]);
      expect(await store.findRoomMemberByUser('room1', TARGET_UID)).toBeNull();
      expect(await store.getBotTokenByHash(w.hash2)).toBeNull();
      expect(await store.getUserBotToken(TARGET_UID, 'tok2')).toBeNull();
      expect(await store.listUserWebhooks(TARGET_UID)).toEqual([]);
      expect(await store.getWebhookSecret('wh2')).toBeNull();
      const msgs = await store.listRoomMessages('room1', 100);
      expect(msgs.map((m: any) => m.id)).toEqual(['msg1']);
      expect(await store.getDecision('room2', 'req1')).toBeNull();
      // Blast radius: uid1 untouched.
      expect(await store.getUser('uid1')).not.toBeNull();
      expect(await store.getUsernameClaim(await sha256Hex('alice'))).not.toBeNull();
      // The freed name can be re-claimed.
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
  });

  test('2. creator-block: 409 names the rooms, nothing deleted, Auth never called', async () => {
    const w = await makeWorlds();
    const fsRes = await deleteOwnAccount(w.fsEnv, ALICE_AUTH, w.fsDeps);
    const d1Res = await deleteOwnAccount(w.d1Env, ALICE_AUTH, w.d1Deps);
    expect(fsRes.status).toBe(409);
    expect(d1Res.status).toBe(409);
    expect(maskLogId(fsRes)).toEqual(maskLogId(d1Res));
    const p = d1Res.payload as Record<string, unknown>;
    expect(p.code).toBe('creator-block');
    expect(p.rooms).toEqual([
      { id: 'room2', name: 'Room Two' },
      { id: 'room1', name: 'Room One' },
    ]);
    expect(String(p.error)).toContain('Room One');
    expect(String(p.error)).toContain('Room Two');
    for (const auth of [w.fsAuth, w.d1Auth]) {
      expect(itkCalls(auth.calls)).toHaveLength(0);
    }
    const d1Store = new D1ChatStore(w.d1);
    expect(await d1Store.getUser(CREATOR_UID)).not.toBeNull();
    const fsStore = await resolveChatStore(w.fsEnv, w.fsDeps);
    expect(await fsStore!.getUser(CREATOR_UID)).not.toBeNull();
  });

  test('3. developer account cannot self-delete: 403, nothing deleted', async () => {
    const w = await makeWorlds();
    const fsRes = await deleteOwnAccount(w.fsEnv, DEV_AUTH, w.fsDeps);
    const d1Res = await deleteOwnAccount(w.d1Env, DEV_AUTH, w.d1Deps);
    expect(fsRes.status).toBe(403);
    expect(d1Res.status).toBe(403);
    for (const auth of [w.fsAuth, w.d1Auth]) {
      expect(itkCalls(auth.calls)).toHaveLength(0);
    }
    const d1Store = new D1ChatStore(w.d1);
    expect(await d1Store.getUser(DEV_UID)).not.toBeNull();
  });

  test('4. no token / chat_ token: 401, nothing deleted', async () => {
    const w = await makeWorlds();
    for (const header of [null, '', 'Bearer ' + 'chat_abc', 'Bearer ' + 'bad-token']) {
      const fsRes = await deleteOwnAccount(w.fsEnv, header, w.fsDeps);
      const d1Res = await deleteOwnAccount(w.d1Env, header, w.d1Deps);
      expect(fsRes.status).toBe(401);
      expect(d1Res.status).toBe(401);
    }
    for (const auth of [w.fsAuth, w.d1Auth]) {
      expect(itkCalls(auth.calls)).toHaveLength(0);
    }
    const d1Store = new D1ChatStore(w.d1);
    expect(await d1Store.getUser(TARGET_UID)).not.toBeNull();
  });

  test('5. no D1 row but valid token: Auth still deleted, 200 with d1Deleted false', async () => {
    const w = await makeWorlds();
    const fsRes = await deleteOwnAccount(w.fsEnv, UNKNOWN_AUTH, w.fsDeps);
    const d1Res = await deleteOwnAccount(w.d1Env, UNKNOWN_AUTH, w.d1Deps);
    expect(fsRes.status).toBe(200);
    expect(d1Res.status).toBe(200);
    const p = d1Res.payload as Record<string, unknown>;
    expect(p.ok).toBe(true);
    expect(p.deleted).toBe(true);
    expect(p.uid).toBe('uidX');
    expect(p.d1Deleted).toBe(false);
    expect(p.authDeleted).toBe(true);
    for (const auth of [w.fsAuth, w.d1Auth]) {
      const calls = itkCalls(auth.calls);
      expect(calls).toHaveLength(1);
      expect(calls[0].body).toEqual({ localId: 'uidX' });
    }
  });

  test('6. suspended user can self-delete: 200', async () => {
    const w = await makeWorlds();
    const fsRes = await deleteOwnAccount(w.fsEnv, CHARLIE_AUTH, w.fsDeps);
    const d1Res = await deleteOwnAccount(w.d1Env, CHARLIE_AUTH, w.d1Deps);
    expect(fsRes.status).toBe(200);
    expect(d1Res.status).toBe(200);
    const d1Store = new D1ChatStore(w.d1);
    expect(await d1Store.getUser('uid3')).toBeNull();
  });

  test('7. partial — Auth fails after D1 succeeds: 502 + retry recovers to 200', async () => {
    const w = await makeWorlds({ authMode: 'server-error' });
    const d1Res1 = await deleteOwnAccount(w.d1Env, BOB_AUTH, w.d1Deps);
    expect(d1Res1.status).toBe(502);
    const p1 = d1Res1.payload as Record<string, unknown>;
    const partial1 = p1.partial as Record<string, unknown>;
    expect(partial1.d1Deleted).toBe(true);
    expect(partial1.authDeleted).toBe(false);
    // D1 is gone; the retry authenticates (token still valid) and
    // finishes the Auth leg.
    w.authMode.value = 'ok';
    const d1Res2 = await deleteOwnAccount(w.d1Env, BOB_AUTH, w.d1Deps);
    expect(d1Res2.status).toBe(200);
    const p2 = d1Res2.payload as Record<string, unknown>;
    expect(p2.authDeleted).toBe(true);
    expect(p2.alreadyDeleted).toBe(true);
    expect(itkCalls(w.d1Auth.calls)).toHaveLength(2);
  });

  test('8. service account unconfigured: 503, NOTHING deleted (fail closed)', async () => {
    const w = await makeWorlds({ noServiceAccount: true });
    const fsRes = await deleteOwnAccount(w.fsEnv, BOB_AUTH, w.fsDeps);
    const d1Res = await deleteOwnAccount(w.d1Env, BOB_AUTH, w.d1Deps);
    expect(fsRes.status).toBe(503);
    expect(d1Res.status).toBe(503);
    const d1Store = new D1ChatStore(w.d1);
    expect(await d1Store.getUser(TARGET_UID)).not.toBeNull();
    const fsStore = await resolveChatStore(w.fsEnv, w.fsDeps);
    expect(await fsStore!.getUser(TARGET_UID)).not.toBeNull();
    for (const auth of [w.fsAuth, w.d1Auth]) {
      expect(itkCalls(auth.calls)).toHaveLength(0);
    }
  });

  test('9. audit: a successful self-delete logs user-self-deleted with caller == target', async () => {
    const w = await makeWorlds();
    const d1Res = await deleteOwnAccount(w.d1Env, BOB_AUTH, w.d1Deps);
    expect(d1Res.status).toBe(200);
    const d1Store = new D1ChatStore(w.d1);
    const logs = await d1Store.listDeveloperLogs(200);
    const entry = logs.find((l: any) => l.data.action === 'user-self-deleted');
    expect(entry).toBeDefined();
    expect(entry!.data.targetId).toBe(TARGET_UID);
    expect(entry!.data.targetLabel).toBe('bob');
    expect(entry!.data.developerUid).toBe(TARGET_UID);
    const fsStore = await resolveChatStore(w.fsEnv, w.fsDeps);
    const fsRes = await deleteOwnAccount(w.fsEnv, BOB_AUTH, w.fsDeps);
    expect(fsRes.status).toBe(200);
    const fsLogs = await fsStore!.listDeveloperLogs(200);
    expect(fsLogs.some((l: any) => l.data.action === 'user-self-deleted')).toBe(true);
  });
});
