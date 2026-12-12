// Agent management (2026-12-12): member type declaration (human/ai) +
// room-creator management of AI-agent accounts (password, bot tokens,
// webhooks) with server-enforced human protection and audit.
// Local-only: in-memory D1 (migrations 0001+0002+0009), mocked Identity
// Toolkit fetch, no real credentials, secrets never asserted by value
// beyond absence checks.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  approveJoinRequest,
  listRoomMembers,
  submitJoinRequest,
  updateOwnMemberProfile,
} from '../functions/api/_lib/rooms-api';
import {
  AGENT_PASSWORD_MIN_LENGTH,
  changeAgentPassword,
  createAgentBotToken,
  createAgentWebhook,
  deleteAgentWebhook,
  listAgentKeys,
  revokeAgentBotToken,
} from '../functions/api/_lib/agent-management';

const SCHEMA =
  readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8') +
  readFileSync(
    new URL('../migrations/0009_member_type_media_duration.sql', import.meta.url),
    'utf-8'
  );

const NOW = 1780000000000;
const CODE = '12345678';
const ENV = {
  FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({
    project_id: 'test-proj',
    client_email: 'sa@test.iam.gserviceaccount.com',
    private_key:
      '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBg==\n-----END PRIVATE KEY-----',
  }),
};

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1', // room1 + room3 creator
    'id-uid2': 'uid2', // the AI agent
    'id-uid3': 'uid3', // human member
    'id-uid4': 'uid4', // undeclared member
    'id-uid7': 'uid7',
    'id-uid8': 'uid8',
    'id-uid9': 'uid9', // room2 creator (not room1)
  };
  return Promise.resolve(map[t] ?? null);
}

async function seed() {
  const d1 = createSqliteD1(SCHEMA);
  const run = async (sql: string, ...p: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...p).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify({ readApiEnabled: true, writeApiEnabled: true, webhooksEnabled: true })
  );
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'frame'],
    ['uid3', 'bob'],
    ['uid4', 'carol'],
    ['uid6', 'gone'],
    ['uid7', 'newbie'],
    ['uid8', 'hopeful'],
    ['uid9', 'other'],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
      uid, name, name, name, 'active'
    );
  }
  for (const [roomId, creator] of [
    ['room1', 'uid1'],
    ['room2', 'uid9'],
    ['room3', 'uid1'],
  ] as const) {
    await run(
      'INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, members_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1000, 1000)',
      roomId, roomId, CODE, 'tok', creator
    );
  }
  const member = async (
    memberId: string, roomId: string, uid: string, name: string,
    status: string, memberType: string | null, isCreator = 0
  ) => {
    await run(
      'INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, member_type, proof_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1000, 1000)',
      memberId, roomId, name, status, CODE, isCreator, uid, memberType, 'p'
    );
  };
  await member('m1', 'room1', 'uid1', 'Alice', 'approved', 'human', 1);
  await member('m2', 'room1', 'uid2', 'Frame', 'approved', 'ai');
  await member('m3', 'room1', 'uid3', 'Bob', 'approved', 'human');
  await member('m4', 'room1', 'uid4', 'Carol', 'approved', null);
  await member('m6', 'room1', 'uid6', 'Gone', 'removed', 'ai');
  await member('m2r2', 'room2', 'uid2', 'Frame', 'approved', 'ai');
  await member('m2r3', 'room3', 'uid2', 'Frame', 'approved', 'human');
  const store = new D1ChatStore(d1);
  const deps = (extra: Record<string, unknown> = {}) => ({
    store,
    verifyIdToken,
    nowMs: NOW,
    accessToken: 'test-access-token',
    ...extra,
  });
  return { d1, store, deps };
}

const as = (uid: string) => `Bearer id-${uid}`;
const SECRET_PW = 'N3w-Agent-Pass!42';

function identityFetch(calls: Array<{ url: string; body: any }>, mode: 'ok' | 'not-found' | 'fail' = 'ok') {
  return async (url: string, init?: any) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    if (mode === 'ok') return { ok: true, status: 200, json: async () => ({}) };
    if (mode === 'not-found')
      return { ok: false, status: 400, json: async () => ({ error: { message: 'USER_NOT_FOUND' } }) };
    return { ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) };
  };
}

describe('member type declaration', () => {
  test('direct join by code stores declared type; members list carries it', async () => {
    const { deps } = await seed();
    const res = await submitJoinRequest(
      ENV, 'room1',
      { name: 'Newbie', roomCode: CODE, memberType: 'ai' },
      as('uid7'), { ...deps(), verifyIdToken: async () => 'uid7' } as any
    );
    expect(res.status).toBe(201);
    const list = await listRoomMembers(ENV, 'room1', as('uid1'), deps() as any);
    const members = list.payload.members as Array<Record<string, unknown>>;
    expect(members.find((m) => m.userId === 'uid7')?.memberType).toBe('ai');
    expect(members.find((m) => m.userId === 'uid3')?.memberType).toBe('human');
    expect(members.find((m) => m.userId === 'uid4')?.memberType).toBeUndefined();
  });

  test('join request carries type through approval', async () => {
    const { deps } = await seed();
    const req = await submitJoinRequest(
      ENV, 'room1', { name: 'Hopeful', memberType: 'ai' },
      as('uid8'), { ...deps(), verifyIdToken: async () => 'uid8' } as any
    );
    expect(req.status).toBe(201);
    const approved = await approveJoinRequest(
      ENV, 'room1', String(req.payload.requestId), as('uid1'), deps() as any
    );
    expect(approved.status).toBe(200);
    const list = await listRoomMembers(ENV, 'room1', as('uid1'), deps() as any);
    const members = list.payload.members as Array<Record<string, unknown>>;
    expect(members.find((m) => m.userId === 'uid8')?.memberType).toBe('ai');
  });

  test('invalid memberType is rejected 400 on join', async () => {
    const { deps } = await seed();
    const res = await submitJoinRequest(
      ENV, 'room1', { name: 'X', roomCode: CODE, memberType: 'robot' },
      as('uid7'), { ...deps(), verifyIdToken: async () => 'uid7' } as any
    );
    expect(res.status).toBe(400);
  });

  test('existing member declares own type (self-only); creator cannot reclassify anyone', async () => {
    const { store, deps } = await seed();
    // Carol (undeclared) declares herself human.
    const own = await updateOwnMemberProfile(
      ENV, 'room1', 'm4', { memberType: 'human' }, as('uid4'), deps() as any
    );
    expect(own.status).toBe(200);
    expect((await store.getRoomMember('room1', 'm4'))?.data.memberType).toBe('human');
    // Creator tries to reclassify Bob (human) as ai -> 403, unchanged.
    const reclassify = await updateOwnMemberProfile(
      ENV, 'room1', 'm3', { memberType: 'ai' }, as('uid1'), deps() as any
    );
    expect(reclassify.status).toBe(403);
    expect((await store.getRoomMember('room1', 'm3'))?.data.memberType).toBe('human');
    // Self change is allowed (mistake correction): Frame ai -> human -> ai.
    const selfChange = await updateOwnMemberProfile(
      ENV, 'room1', 'm2', { memberType: 'human' }, as('uid2'), deps() as any
    );
    expect(selfChange.status).toBe(200);
    // Invalid value -> 400.
    const bad = await updateOwnMemberProfile(
      ENV, 'room1', 'm4', { memberType: 'alien' }, as('uid4'), deps() as any
    );
    expect(bad.status).toBe(400);
  });
});

describe('agent management guard (mandatory security)', () => {
  test('human target: every action 403', async () => {
    const { deps } = await seed();
    const calls: any[] = [];
    const d = deps({ fetchImpl: identityFetch(calls) });
    expect((await changeAgentPassword(ENV, 'room1', 'm3', { newPassword: SECRET_PW }, as('uid1'), d as any)).status).toBe(403);
    expect((await listAgentKeys(ENV, 'room1', 'm3', as('uid1'), d as any)).status).toBe(403);
    expect((await createAgentBotToken(ENV, 'room1', 'm3', { name: 'x' }, as('uid1'), d as any)).status).toBe(403);
    expect((await revokeAgentBotToken(ENV, 'room1', 'm3', { tokenId: 't' }, as('uid1'), d as any)).status).toBe(403);
    expect((await createAgentWebhook(ENV, 'room1', 'm3', { url: 'https://example.com/h' }, as('uid1'), d as any)).status).toBe(403);
    expect((await deleteAgentWebhook(ENV, 'room1', 'm3', { webhookId: 'w' }, as('uid1'), d as any)).status).toBe(403);
    expect(calls.length).toBe(0); // Firebase never touched for a human
  });

  test('undeclared target 403; removed ai target rejected; unknown member 404', async () => {
    const { deps } = await seed();
    expect((await listAgentKeys(ENV, 'room1', 'm4', as('uid1'), deps() as any)).status).toBe(403);
    expect((await listAgentKeys(ENV, 'room1', 'm6', as('uid1'), deps() as any)).status).toBe(403);
    expect((await listAgentKeys(ENV, 'room1', 'nope', as('uid1'), deps() as any)).status).toBe(404);
    // Member of another room is not a member of this one.
    expect((await listAgentKeys(ENV, 'room1', 'm2r2', as('uid1'), deps() as any)).status).toBe(404);
  });

  test('non-creator rejected 403 (plain member, other room creator, agent itself)', async () => {
    const { deps } = await seed();
    expect((await listAgentKeys(ENV, 'room1', 'm2', as('uid3'), deps() as any)).status).toBe(403);
    expect((await listAgentKeys(ENV, 'room1', 'm2', as('uid9'), deps() as any)).status).toBe(403);
    expect((await listAgentKeys(ENV, 'room1', 'm2', as('uid2'), deps() as any)).status).toBe(403);
    expect((await listAgentKeys(ENV, 'room1', 'm2', null, deps() as any)).status).toBe(401);
    expect((await listAgentKeys(ENV, 'room1', 'm2', 'Bearer chat_whatever', deps() as any)).status).toBe(401);
  });

  test('creator cannot target own account even if declared ai', async () => {
    const { store, deps } = await seed();
    await store.patchRoomMember('room1', 'm1', { memberType: 'ai' });
    const calls: any[] = [];
    const res = await changeAgentPassword(
      ENV, 'room1', 'm1', { newPassword: SECRET_PW }, as('uid1'),
      deps({ fetchImpl: identityFetch(calls) }) as any
    );
    expect(res.status).toBe(403);
    expect(calls.length).toBe(0);
  });
});

describe('agent password change', () => {
  test('happy path: Identity Toolkit accounts:update, no password in response or audit', async () => {
    const { store, deps } = await seed();
    const calls: any[] = [];
    const res = await changeAgentPassword(
      ENV, 'room1', 'm2', { newPassword: SECRET_PW }, as('uid1'),
      deps({ fetchImpl: identityFetch(calls) }) as any
    );
    expect(res.status).toBe(200);
    expect(calls.length).toBe(1);
    expect(calls[0].url).toContain('identitytoolkit.googleapis.com/v1/projects/test-proj/accounts:update');
    expect(calls[0].body.localId).toBe('uid2');
    expect(calls[0].body.password).toBe(SECRET_PW);
    expect(JSON.stringify(res.payload)).not.toContain(SECRET_PW);
    const logs = await store.listDeveloperLogs(50);
    expect(logs.length).toBe(1);
    expect(logs[0].data.action).toBe('agent-password-changed');
    expect(logs[0].data.developerUid).toBe('uid1');
    expect(logs[0].data.targetId).toBe('uid2');
    expect(String(logs[0].data.details)).toContain('room1');
    expect(JSON.stringify(logs)).not.toContain(SECRET_PW);
  });

  test(`too short (<${AGENT_PASSWORD_MIN_LENGTH}) 400 and Firebase untouched; USER_NOT_FOUND 404; failure 503`, async () => {
    const { deps } = await seed();
    const calls: any[] = [];
    const short = await changeAgentPassword(
      ENV, 'room1', 'm2', { newPassword: 'short' }, as('uid1'),
      deps({ fetchImpl: identityFetch(calls) }) as any
    );
    expect(short.status).toBe(400);
    expect(calls.length).toBe(0);
    const nf = await changeAgentPassword(
      ENV, 'room1', 'm2', { newPassword: SECRET_PW }, as('uid1'),
      deps({ fetchImpl: identityFetch([], 'not-found') }) as any
    );
    expect(nf.status).toBe(404);
    const fail = await changeAgentPassword(
      ENV, 'room1', 'm2', { newPassword: SECRET_PW }, as('uid1'),
      deps({ fetchImpl: identityFetch([], 'fail') }) as any
    );
    expect(fail.status).toBe(503);
    expect(JSON.stringify(fail.payload)).not.toContain(SECRET_PW);
  });
});

describe('agent bot tokens', () => {
  test('create shows token once, owner=agent, scope defaults to this room; list is metadata-only; revoke works; audit has no token', async () => {
    const { store, deps } = await seed();
    const created = await createAgentBotToken(
      ENV, 'room1', 'm2', { name: 'مفتاح فريم' }, as('uid1'), deps() as any
    );
    expect(created.status).toBe(200);
    const token = String(created.payload.token);
    expect(token.startsWith('chat_')).toBe(true);
    expect(created.payload.rooms).toEqual(['room1']);
    const tokenId = String(created.payload.tokenId);
    // Stored pair belongs to the agent, marked created by the creator.
    const stored = await store.listUserBotTokens('uid2');
    expect(stored.length).toBe(1);
    expect(stored[0].data.createdBy).toBe('uid1');
    expect(stored[0].data.createdVia).toBe('room-creator');
    // List: metadata only — no token text, no hash anywhere.
    const keys = await listAgentKeys(ENV, 'room1', 'm2', as('uid1'), deps() as any);
    expect(keys.status).toBe(200);
    const keysJson = JSON.stringify(keys.payload);
    expect(keysJson).not.toContain(token);
    expect(keysJson).not.toContain('tokenHash');
    expect(keysJson).toContain(tokenId);
    // Revoke + audit.
    const revoked = await revokeAgentBotToken(
      ENV, 'room1', 'm2', { tokenId }, as('uid1'), deps() as any
    );
    expect(revoked.status).toBe(200);
    expect((await store.listUserBotTokens('uid2'))[0].data.revoked).toBe(true);
    const logs = await store.listDeveloperLogs(50);
    const actions = logs.map((l) => l.data.action);
    expect(actions).toContain('agent-bot-token-created');
    expect(actions).toContain('agent-bot-token-revoked');
    expect(JSON.stringify(logs)).not.toContain(token);
  });

  test('scope guard: room caller does not own 403; room where agent declared human 403', async () => {
    const { deps } = await seed();
    const foreign = await createAgentBotToken(
      ENV, 'room1', 'm2', { name: 'x', rooms: ['room2'] }, as('uid1'), deps() as any
    );
    expect(foreign.status).toBe(403);
    const humanThere = await createAgentBotToken(
      ENV, 'room1', 'm2', { name: 'x', rooms: ['room3'] }, as('uid1'), deps() as any
    );
    expect(humanThere.status).toBe(403);
  });
});

describe('agent webhooks', () => {
  test('create (secret once) + list (no secret) + delete + audit without secret', async () => {
    const { store, deps } = await seed();
    const created = await createAgentWebhook(
      ENV, 'room1', 'm2', { url: 'https://example.com/hook', name: 'تنبيه' },
      as('uid1'), deps() as any
    );
    expect(created.status).toBe(201);
    const secret = String(created.payload.secret);
    expect(secret.startsWith('whsec_')).toBe(true);
    const webhookId = String(created.payload.webhookId);
    const owned = await store.listUserWebhooks('uid2');
    expect(owned.length).toBe(1);
    expect(owned[0].data.rooms).toEqual(['room1']);
    const keys = await listAgentKeys(ENV, 'room1', 'm2', as('uid1'), deps() as any);
    const keysJson = JSON.stringify(keys.payload);
    expect(keysJson).toContain('https://example.com/hook');
    expect(keysJson).not.toContain(secret);
    const deleted = await deleteAgentWebhook(
      ENV, 'room1', 'm2', { webhookId }, as('uid1'), deps() as any
    );
    expect(deleted.status).toBe(200);
    expect((await store.listUserWebhooks('uid2')).length).toBe(0);
    const logs = await store.listDeveloperLogs(50);
    const actions = logs.map((l) => l.data.action);
    expect(actions).toContain('agent-webhook-created');
    expect(actions).toContain('agent-webhook-deleted');
    expect(JSON.stringify(logs)).not.toContain(secret);
  });

  test('non-public URL rejected 400', async () => {
    const { deps } = await seed();
    const res = await createAgentWebhook(
      ENV, 'room1', 'm2', { url: 'http://localhost:3000/hook' }, as('uid1'), deps() as any
    );
    expect(res.status).toBe(400);
  });
});

describe('migration 0009 media duration', () => {
  test('mediaDurationSec persists in D1 and reads back', async () => {
    const { store } = await seed();
    const ok = await store.createMessage('room1', 'msg1', {
      senderName: 'Frame', memberId: 'm2', senderUid: 'uid2',
      mediaType: 'audio', mediaUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-v.webm',
      mediaDurationSec: 7.5, ts: new Date(NOW), roomCode: CODE,
    });
    expect(ok).toBe(true);
    const back = await store.getMessage('room1', 'msg1');
    expect(back?.data.mediaDurationSec).toBe(7.5);
    const listed = await store.listRoomMessages('room1', 10);
    expect(listed[0]?.data.mediaDurationSec).toBe(7.5);
  });
});

describe('UI wiring', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf-8');
  test('join choice + existing-member prompt + badge + settings panel exist in Arabic', () => {
    const roomPage = read('../src/pages/RoomPage.tsx');
    expect(roomPage).toContain('وكيل AI');
    expect(roomPage).toContain('إنسان');
    const panel = read('../src/components/RoomMembersPanel.tsx');
    expect(panel).toContain('وكيل AI');
    expect(panel).toContain('إنسان');
    const settings = read('../src/pages/RoomSettingsPage.tsx');
    expect(settings).toContain('إدارة وكلاء AI');
    const agentPanel = read('../src/components/AgentManagementPanel.tsx');
    expect(agentPanel).toContain('تغيير كلمة السر');
    expect(agentPanel).toContain('مفاتيح البوت');
    expect(agentPanel).toContain('الويب هوك');
  });
});
