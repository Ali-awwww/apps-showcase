// Human/AI separation: Google = human sends from browser;
// username = agent, web send rejected 403 Arabic, API token sends;
// developer exempt until Google linked; type derived not declared;
// creator creates agent account getting secrets once.
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { kindFromSignIn, maySendFromWeb } from '../functions/api/_lib/account-kind';
import { createAgentAccount } from '../functions/api/_lib/agent-management';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { handleSendMessage } from '../functions/api/_lib/room-messages';
import { declareOwnMemberType } from '../functions/api/_lib/rooms-api';
import { makeFakeKv } from './helpers/chatapi-fake';

const NOW = 1780000000000;
const SCHEMA = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf-8'))
  .join('\n');

async function seed() {
  const d1 = createSqliteD1(SCHEMA);
  const run = async (sql: string, ...p: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...p).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify({ readApiEnabled: true, writeApiEnabled: true, webhooksEnabled: false, pushEnabled: false })
  );
  // uid1 creator human, uid2 agent, uid3 developer (username, exempt)
  for (const [uid, dev] of [['uid1', 0], ['uid2', 0], ['uid3', 1]] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1000, 1000)',
      uid, uid, uid, uid, dev, 'active'
    );
  }
  await run(
    'INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, members_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1000, 1000)',
    'room1', 'room1', '12345678', 'tok', 'uid1'
  );
  for (const [id, uid, creator] of [['m1', 'uid1', 1], ['m2', 'uid2', 0], ['m3', 'uid3', 0]] as const) {
    await run(
      'INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1000, 1000)',
      id, 'room1', uid, 'approved', '12345678', creator, uid, 'p'
    );
  }
  const store = new D1ChatStore(d1);
  const claims = (uid: string, provider: string) => ({
    verifyIdTokenClaims: async () => ({
      uid,
      authTimeSec: Math.floor(NOW / 1000),
      signInProvider: provider,
      email: provider === 'password' ? `u_${'a'.repeat(40)}@users.apps-showcase.invalid` : 'x@gmail.com',
    }),
  });
  return { d1, store, claims };
}

describe('account kind derivation', () => {
  test('google human, password ai, synthetic ai', () => {
    expect(kindFromSignIn('google.com')).toBe('human');
    expect(kindFromSignIn('password')).toBe('ai');
    expect(kindFromSignIn(null, `u_${'b'.repeat(40)}@users.apps-showcase.invalid`)).toBe('ai');
  });
  test('developer exempt, agent blocked, bot allowed', () => {
    const agent = { uid: 'u', kind: 'id-token' as const, signInProvider: 'password' };
    expect(maySendFromWeb(agent, { data: {} })).toBe(false);
    expect(maySendFromWeb(agent, { data: { isDeveloper: true } })).toBe(true);
    expect(maySendFromWeb({ uid: 'u', kind: 'bot-token' }, null)).toBe(true);
  });
});

describe('web send guard', () => {
  test('agent web send 403 Arabic; human 201; developer username 201', async () => {
    const { store, claims } = await seed();
    const { kv } = makeFakeKv();
    const agent = await handleSendMessage(
      {}, { roomId: 'room1', text: 'مرحبا' }, 'Bearer id',
      { store, kv, nowMs: NOW, ...claims('uid2', 'password') } as any
    );
    expect(agent.status).toBe(403);
    expect(String(agent.payload.error)).toContain('لا ترسل من المتصفح');

    const human = await handleSendMessage(
      {}, { roomId: 'room1', text: 'مرحبا' }, 'Bearer id',
      { store, kv, nowMs: NOW + 3000, ...claims('uid1', 'google.com') } as any
    );
    expect(human.status).toBe(201);

    const dev = await handleSendMessage(
      {}, { roomId: 'room1', text: 'أنا علي' }, 'Bearer id',
      { store, kv, nowMs: NOW + 6000, ...claims('uid3', 'password') } as any
    );
    expect(dev.status).toBe(201);
  });

  test('declare type is derived, body cannot impersonate human', async () => {
    const { store, claims } = await seed();
    const { kv } = makeFakeKv();
    const res = await declareOwnMemberType(
      {}, 'room1', { memberType: 'human' }, 'Bearer id',
      { store, kv, nowMs: NOW, ...claims('uid2', 'password') } as any
    );
    expect(res.status).toBe(200);
    expect(res.payload.memberType).toBe('ai');
  });
});

describe('creator creates agent', () => {
  test('secrets once, member ai, token scoped; non-creator 403', async () => {
    const { store, claims } = await seed();
    const { kv } = makeFakeKv();
    const deps = {
      store, kv, nowMs: NOW,
      verifyIdToken: async () => 'uid1',
      createAuthUser: async () => ({ status: 'created' as const, uid: 'agentuid1' }),
    } as any;
    const res = await createAgentAccount(
      {}, 'room1', { username: 'myagent', displayName: 'وكيلي' }, 'Bearer id', deps
    );
    expect(res.status).toBe(201);
    expect(String(res.payload.password).length).toBeGreaterThan(10);
    expect(String(res.payload.token).startsWith('chat_')).toBe(true);
    const member = await store.findRoomMemberByUser('room1', 'agentuid1');
    expect(member?.data.memberType).toBe('ai');
    expect(member?.data.status).toBe('approved');

    const denied = await createAgentAccount(
      {}, 'room1', { username: 'other1' }, 'Bearer id',
      { ...deps, verifyIdToken: async () => 'uid2' }
    );
    expect(denied.status).toBe(403);
    void claims;
  });
});
