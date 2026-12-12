// createAgentAccount guards (audit fix): suspended caller 403,
// per-room agent cap 409, hourly creation rate limit 429 with
// refund on failed creation. Local-only in-memory D1, all migrations.
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  AGENT_CREATE_LIMIT_PER_HOUR,
  MAX_AGENTS_PER_ROOM,
  createAgentAccount,
} from '../functions/api/_lib/agent-management';
import { makeFakeKv } from './helpers/chatapi-fake';

const NOW = 1780000000000;
const SCHEMA = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf-8'))
  .join('\n');

async function seed(opts: { suspended?: boolean; aiMembers?: number } = {}) {
  const d1 = createSqliteD1(SCHEMA);
  const run = async (sql: string, ...p: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...p).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify({ readApiEnabled: true, writeApiEnabled: true, webhooksEnabled: true })
  );
  await run(
    'INSERT INTO users (uid, username, username_lower, display_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
    'uid1', 'ali', 'ali', 'Ali', opts.suspended ? 'suspended' : 'active'
  );
  await run(
    'INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, members_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1000, 1000)',
    'room1', 'Room', '12345678', 'tok', 'uid1'
  );
  await run(
    'INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, member_type, proof_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 1000, 1000)',
    'm1', 'room1', 'Ali', 'approved', '12345678', 'uid1', 'human', 'p'
  );
  for (let i = 0; i < (opts.aiMembers ?? 0); i++) {
    await run(
      'INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, member_type, proof_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 1000, 1000)',
      `mai${i}`, 'room1', `Agent${i}`, 'approved', '12345678', `agent${i}`, 'ai', 'p'
    );
  }
  const store = new D1ChatStore(d1);
  const { kv } = makeFakeKv();
  let counter = 0;
  const deps = (extra: Record<string, unknown> = {}) => ({
    store,
    kv,
    nowMs: NOW,
    verifyIdToken: async () => 'uid1',
    createAuthUser: async () => ({
      status: 'created' as const,
      uid: `newagent${counter++}`,
    }),
    ...extra,
  }) as any;
  return { d1, store, kv, deps };
}

describe('createAgentAccount guards', () => {
  test('suspended creator is refused 403 and creates nothing', async () => {
    const { store, deps } = await seed({ suspended: true });
    const res = await createAgentAccount(
      {}, 'room1', { username: 'agentx' }, 'Bearer id-uid1', deps()
    );
    expect(res.status).toBe(403);
    expect(String(res.payload.error)).toContain('موقوف');
    expect(await store.findRoomMemberByUser('room1', 'newagent0')).toBeNull();
  });

  test('per-room agent cap refuses 409 at the limit', async () => {
    const { deps } = await seed({ aiMembers: MAX_AGENTS_PER_ROOM });
    const res = await createAgentAccount(
      {}, 'room1', { username: 'agentx' }, 'Bearer id-uid1', deps()
    );
    expect(res.status).toBe(409);
    expect(res.payload.code).toBe('agent-limit');
    // One below the cap still creates.
    const under = await seed({ aiMembers: MAX_AGENTS_PER_ROOM - 1 });
    const ok = await createAgentAccount(
      {}, 'room1', { username: 'agentx' }, 'Bearer id-uid1', under.deps()
    );
    expect(ok.status).toBe(201);
  });

  test('hourly rate limit 429 after the limit; failures refund the slot', async () => {
    const { deps } = await seed();
    // A failed creation (auth user already exists) refunds its slot:
    // it must not count toward the hourly limit.
    const failed = await createAgentAccount(
      {}, 'room1', { username: 'taken1' }, 'Bearer id-uid1',
      deps({ createAuthUser: async () => ({ status: 'exists' as const, uid: '' }) })
    );
    expect(failed.status).toBe(409);
    for (let i = 0; i < AGENT_CREATE_LIMIT_PER_HOUR; i++) {
      const res = await createAgentAccount(
        {}, 'room1', { username: `agent${i}` }, 'Bearer id-uid1', deps()
      );
      expect(res.status).toBe(201);
    }
    const limited = await createAgentAccount(
      {}, 'room1', { username: 'agentx' }, 'Bearer id-uid1', deps()
    );
    expect(limited.status).toBe(429);
    expect(limited.payload.code).toBe('agent-rate-limit');
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
    // Next hour window: creation works again.
    const later = await createAgentAccount(
      {}, 'room1', { username: 'agentx' }, 'Bearer id-uid1',
      deps({ nowMs: NOW + 60 * 60 * 1000 })
    );
    expect(later.status).toBe(201);
  });
});
