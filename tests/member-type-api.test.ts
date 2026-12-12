// Member-type self-declaration via API (2026-12-12): agents never enter
// the site, they hold a chat_ bot token — PATCH /api/rooms/[id]/member-type
// lets a member declare OWN type ('ai' | 'human') with that token (or a
// Firebase ID token), so the creator's «إدارة وكلاء AI» panel can see them.
// Local-only: in-memory D1 (migrations 0001+0002+0009), fake test tokens.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { declareOwnMemberType } from '../functions/api/_lib/rooms-api';

const SCHEMA =
  readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf-8') +
  readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8') +
  readFileSync(
    new URL('../migrations/0009_member_type_media_duration.sql', import.meta.url),
    'utf-8'
  );

const NOW = 1780000000000;
const CODE = '12345678';
const ENV = {};

// Fake local-only bot tokens (never real credentials).
const AGENT_TOKEN = 'chat_test_agent_token_room1';
const OUTSIDER_TOKEN = 'chat_test_outsider_token_room1';
const REVOKED_TOKEN = 'chat_test_revoked_token_room1';

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1', // room1 creator, human
    'id-uid2': 'uid2', // the agent (undeclared)
    'id-uid5': 'uid5', // not a member anywhere
  };
  return Promise.resolve(map[t] ?? null);
}

async function seed() {
  const d1 = createSqliteD1(SCHEMA);
  const run = async (sql: string, ...p: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...p).run();
  };
  for (const [uid, name] of [
    ['uid1', 'alice'],
    ['uid2', 'frame'],
    ['uid3', 'bob'],
    ['uid5', 'outsider'],
    ['uid6', 'gone'],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
      uid, name, name, name, 'active'
    );
  }
  for (const [roomId, creator] of [
    ['room1', 'uid1'],
    ['room2', 'uid1'],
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
  await member('m2', 'room1', 'uid2', 'Frame', 'approved', null); // undeclared agent
  await member('m3', 'room1', 'uid3', 'Bob', 'approved', 'human');
  await member('m6', 'room1', 'uid6', 'Gone', 'removed', null);
  await member('m2r2', 'room2', 'uid2', 'Frame', 'approved', null);
  const botToken = async (
    token: string, tokenId: string, uid: string, rooms: string[], revoked = 0
  ) => {
    await run(
      'INSERT INTO bot_tokens (token_hash, token_id, uid, rooms, revoked, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, 1000, NULL)',
      await sha256Hex(token), tokenId, uid, JSON.stringify(rooms), revoked
    );
  };
  await botToken(AGENT_TOKEN, 'tok-agent', 'uid2', ['room1']);
  await botToken(OUTSIDER_TOKEN, 'tok-outsider', 'uid5', ['room1']);
  await botToken(REVOKED_TOKEN, 'tok-revoked', 'uid2', ['room1'], 1);
  const store = new D1ChatStore(d1);
  const deps = (extra: Record<string, unknown> = {}) => ({
    store,
    verifyIdToken,
    nowMs: NOW,
    ...extra,
  });
  return { d1, store, deps };
}

const bot = (token: string) => `Bearer ${token}`;
const as = (uid: string) => `Bearer id-${uid}`;

describe('PATCH /api/rooms/[id]/member-type — bot token (agent path)', () => {
  test("self declare 'ai' works and persists", async () => {
    const { store, deps } = await seed();
    const res = await declareOwnMemberType(
      ENV, 'room1', { memberType: 'ai' }, bot(AGENT_TOKEN), deps() as any
    );
    expect(res.status).toBe(200);
    expect(res.payload.ok).toBe(true);
    expect(res.payload.memberType).toBe('ai');
    expect(res.payload.memberId).toBe('m2');
    expect((await store.getRoomMember('room1', 'm2'))?.data.memberType).toBe('ai');
  });

  test("bot token cannot declare 'human' (type derived: ai)", async () => {
    const { store, deps } = await seed();
    const res = await declareOwnMemberType(
      ENV, 'room1', { memberType: 'human' }, bot(AGENT_TOKEN), deps() as any
    );
    expect(res.status).toBe(200);
    expect(res.payload.memberType).toBe('ai');
    expect((await store.getRoomMember('room1', 'm2'))?.data.memberType).toBe('ai');
  });

  test('declaring for another is impossible: target fields are ignored', async () => {
    const { store, deps } = await seed();
    // Agent tries to reclassify Bob (m3/uid3, human) via every target field.
    const res = await declareOwnMemberType(
      ENV, 'room1',
      { memberType: 'ai', memberId: 'm3', targetId: 'm3', uid: 'uid3', userId: 'uid3', name: 'Hacked' },
      bot(AGENT_TOKEN), deps() as any
    );
    expect(res.status).toBe(200);
    // Only the caller's own row changed; Bob untouched, name not editable.
    expect((await store.getRoomMember('room1', 'm2'))?.data.memberType).toBe('ai');
    expect((await store.getRoomMember('room1', 'm2'))?.data.name).toBe('Frame');
    expect((await store.getRoomMember('room1', 'm3'))?.data.memberType).toBe('human');
    expect((await store.getRoomMember('room1', 'm3'))?.data.name).toBe('Bob');
  });

  test('non-member rejected 403 (token scoped to the room, owner not a member)', async () => {
    const { store, deps } = await seed();
    const res = await declareOwnMemberType(
      ENV, 'room1', { memberType: 'ai' }, bot(OUTSIDER_TOKEN), deps() as any
    );
    expect(res.status).toBe(403);
    expect(res.payload.ok).toBe(false);
    expect((await store.getRoomMember('room1', 'm2'))?.data.memberType).toBeUndefined();
  });

  test('room outside token scope rejected 403, even though owner is a member there', async () => {
    const { store, deps } = await seed();
    const res = await declareOwnMemberType(
      ENV, 'room2', { memberType: 'ai' }, bot(AGENT_TOKEN), deps() as any
    );
    expect(res.status).toBe(403);
    expect((await store.getRoomMember('room2', 'm2r2'))?.data.memberType).toBeUndefined();
  });

  test('invalid memberType rejected 400; missing derives ai for bot', async () => {
    const { store, deps } = await seed();
    for (const body of [
      { memberType: 'robot' },
      { memberType: 'AI' },
      { memberType: '' },
    ]) {
      const res = await declareOwnMemberType(
        ENV, 'room1', body as any, bot(AGENT_TOKEN), deps() as any
      );
      expect(res.status).toBe(400);
    }
    expect((await store.getRoomMember('room1', 'm2'))?.data.memberType).toBeUndefined();
    const derived = await declareOwnMemberType(
      ENV, 'room1', {}, bot(AGENT_TOKEN), deps() as any
    );
    expect(derived.status).toBe(200);
    expect(derived.payload.memberType).toBe('ai');
  });

  test('unauthenticated / invalid / revoked token rejected 401', async () => {
    const { deps } = await seed();
    for (const header of [
      null,
      '',
      'Bearer chat_no_such_token',
      bot(REVOKED_TOKEN),
      AGENT_TOKEN, // no Bearer prefix
    ]) {
      const res = await declareOwnMemberType(
        ENV, 'room1', { memberType: 'ai' }, header, deps() as any
      );
      expect(res.status).toBe(401);
    }
  });

  test('unknown room 404; malformed room id 400', async () => {
    const { deps } = await seed();
    // Scope check precedes existence for bot tokens: room9 is outside scope.
    expect(
      (await declareOwnMemberType(ENV, 'room9', { memberType: 'ai' }, bot(AGENT_TOKEN), deps() as any)).status
    ).toBe(403);
    // Firebase caller reaches the existence check.
    expect(
      (await declareOwnMemberType(ENV, 'room9', { memberType: 'ai' }, as('uid2'), deps() as any)).status
    ).toBe(404);
    expect(
      (await declareOwnMemberType(ENV, 'bad room!', { memberType: 'ai' }, bot(AGENT_TOKEN), deps() as any)).status
    ).toBe(400);
  });

  test('audit entry written (actor, room, new type; no secret)', async () => {
    const { store, deps } = await seed();
    const res = await declareOwnMemberType(
      ENV, 'room1', { memberType: 'ai' }, bot(AGENT_TOKEN), deps() as any
    );
    expect(res.status).toBe(200);
    expect(res.payload.auditRecorded).toBe(true);
    const logs = await store.listDeveloperLogs(50);
    const entry = logs.find((l) => l.data.action === 'member-type-declared');
    expect(entry).toBeDefined();
    expect(entry?.data.developerUid).toBe('uid2');
    expect(entry?.data.targetId).toBe('uid2');
    const details = JSON.parse(String(entry?.data.details));
    expect(details.roomId).toBe('room1');
    expect(details.memberId).toBe('m2');
    expect(details.memberType).toBe('ai');
    expect(details.via).toBe('bot-token');
    expect(JSON.stringify(logs)).not.toContain(AGENT_TOKEN);
    expect(JSON.stringify(logs)).not.toContain(await sha256Hex(AGENT_TOKEN));
  });
});

describe('PATCH /api/rooms/[id]/member-type — Firebase ID token (web path)', () => {
  test('member declares own type with ID token, no memberId needed', async () => {
    const { store, deps } = await seed();
    const res = await declareOwnMemberType(
      ENV, 'room1', { memberType: 'ai' }, as('uid2'), deps() as any
    );
    expect(res.status).toBe(200);
    expect(res.payload.memberType).toBe('ai');
    expect((await store.getRoomMember('room1', 'm2'))?.data.memberType).toBe('ai');
    const logs = await store.listDeveloperLogs(50);
    const entry = logs.find((l) => l.data.action === 'member-type-declared');
    expect(JSON.parse(String(entry?.data.details)).via).toBe('id-token');
  });

  test('non-member with ID token rejected 403', async () => {
    const { deps } = await seed();
    const res = await declareOwnMemberType(
      ENV, 'room1', { memberType: 'ai' }, as('uid5'), deps() as any
    );
    expect(res.status).toBe(403);
  });
});

describe('route wiring', () => {
  test('Pages route file + server.ts dev mounting exist', () => {
    const route = readFileSync(
      new URL('../functions/api/rooms/[id]/member-type.ts', import.meta.url),
      'utf-8'
    );
    expect(route).toContain('onRequestPatch');
    expect(route).toContain('declareOwnMemberType');
    const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf-8');
    expect(server).toContain("app.patch('/api/rooms/:id/member-type'");
    expect(server).toContain('rooms/[id]/member-type.ts');
  });
});
