// SPEC-DELUSER-FIX2-1.0.0 §6 — RED-first tests for the fix2 cycle.
// Drives the REAL deleteDevUser against a seeded D1-backed store
// (the live path). Each test FAILS on HEAD 8aa2159 and passes after
// the fix. No test edits to make them pass.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { deleteDevUser } from '../functions/api/_lib/dev-api';
import {
  makeFakeKv,
  TEST_ENV,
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
const DEV_AUTH = 'Bearer id-uid9';
const TARGET_UID = 'uid2';

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1',
    'id-uid2': 'uid2',
    'id-uid9': 'uid9',
  };
  return Promise.resolve(map[t] ?? null);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A never-resolving fetch: the R1 hang, reproduced in-process. It holds
// no timer, so a leaked call cannot keep the test process alive.
const neverFetch = (() => new Promise(() => {})) as unknown as typeof fetch;

async function seedMinimal(d1: ReturnType<typeof createSqliteD1>) {
  const run = async (sql: string, ...params: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...params).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('developer', ?, 1000)",
    JSON.stringify({ uid: DEV_UID })
  );
  for (const [uid, name, dev] of [
    [DEV_UID, 'dev', 1],
    [TARGET_UID, 'bob', 0],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, 1000, 1000)',
      uid, name, name, name[0].toUpperCase() + name.slice(1), dev
    );
    await run(
      'INSERT INTO usernames (username_hash, uid, username, created_at) VALUES (?, ?, ?, 1000)',
      await sha256Hex(name), uid, name
    );
  }
}

interface World {
  env: Record<string, string>;
  deps: any;
  d1: ReturnType<typeof createSqliteD1>;
  store: D1ChatStore;
}

async function makeWorld(opts?: {
  saEnv?: Record<string, string> | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  seedTarget?: boolean;
}): Promise<World> {
  const d1 = createSqliteD1(SCHEMA);
  await seedMinimal(d1);
  if (opts?.seedTarget === false) {
    await d1.prepare('DELETE FROM users WHERE uid = ?').bind(TARGET_UID).run();
    await d1.prepare('DELETE FROM usernames WHERE uid = ?').bind(TARGET_UID).run();
  }
  const store = new D1ChatStore(d1);
  const kv = makeFakeKv();
  const env: Record<string, string> =
    opts?.saEnv === null
      ? {}
      : (opts?.saEnv ?? { FCM_SERVICE_ACCOUNT_JSON: TEST_ENV.FCM_SERVICE_ACCOUNT_JSON });
  const deps: any = {
    store,
    kv: kv.kv,
    nowMs: NOW,
    verifyIdToken,
    fetchImpl: opts?.fetchImpl ?? (async () => {
      throw new Error('unexpected fetch call');
    }),
    signJwt: async () => 'fake-signature',
    ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
  };
  return { env, deps, d1, store };
}

async function blockedLogs(store: D1ChatStore) {
  const logs = await store.listDeveloperLogs(100);
  return logs.filter((l: any) => l.data.action === 'dev-user-delete-blocked');
}

// Guarded call: if deleteDevUser never settles (the R1 hang), the test
// fails after the guard instead of hanging the suite.
async function callWithGuard(
  world: World,
  targetUid: string,
  auth: string | null,
  guardMs = 3000
) {
  const settled = await Promise.race([
    deleteDevUser(world.env, targetUid, auth, world.deps).then((r) => ({
      done: true as const,
      r,
    })),
    sleep(guardMs).then(() => ({ done: false as const })),
  ]);
  expect(settled.done).toBe(true);
  if (!settled.done) throw new Error('deleteDevUser never settled (guard)');
  return settled.r;
}

describe('SPEC-DELUSER-FIX2 §6 RED: hung exchange + reason codes + audit', () => {
  test('2. hung token exchange returns 503 with code sa_exchange within the timeout, not a hang', async () => {
    const w = await makeWorld({
      fetchImpl: (async (url: string) => {
        if (typeof url === 'string' && url.includes('oauth2.googleapis.com/token')) {
          return neverFetch(url);
        }
        throw new Error(`unexpected fetch ${url}`);
      }) as unknown as typeof fetch,
      timeoutMs: 200,
    });
    const started = Date.now();
    const res = await callWithGuard(w, TARGET_UID, DEV_AUTH);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(res.status).toBe(503);
    expect((res.payload as Record<string, unknown>).code).toBe('sa_exchange');
    // The 503 left a trace: a blocked audit entry with the reason.
    const logs = await blockedLogs(w.store);
    expect(logs).toHaveLength(1);
    expect((logs[0] as any).data.targetId).toBe(TARGET_UID);
    expect(String((logs[0] as any).data.details)).toContain('sa_exchange');
    // Nothing was deleted.
    expect(await w.store.getUser(TARGET_UID)).not.toBeNull();
  });

  test('3a. service account missing: 503 with code sa_missing AND a blocked audit entry', async () => {
    const w = await makeWorld({ saEnv: null });
    const res = await deleteDevUser(w.env, TARGET_UID, DEV_AUTH, w.deps);
    expect(res.status).toBe(503);
    expect((res.payload as Record<string, unknown>).code).toBe('sa_missing');
    const logs = await blockedLogs(w.store);
    expect(logs).toHaveLength(1);
    expect((logs[0] as any).data.targetId).toBe(TARGET_UID);
    expect((logs[0] as any).data.targetLabel).toBe('bob');
    expect(String((logs[0] as any).data.details)).toContain('sa_missing');
    expect(await w.store.getUser(TARGET_UID)).not.toBeNull();
    expect(await w.store.getUsernameClaim(await sha256Hex('bob'))).not.toBeNull();
  });

  test('3b. service account malformed JSON: 503 with code sa_parse AND a blocked audit entry', async () => {
    const w = await makeWorld({
      saEnv: { FCM_SERVICE_ACCOUNT_JSON: '{not json' },
    });
    const res = await deleteDevUser(w.env, TARGET_UID, DEV_AUTH, w.deps);
    expect(res.status).toBe(503);
    expect((res.payload as Record<string, unknown>).code).toBe('sa_parse');
    expect(await blockedLogs(w.store)).toHaveLength(1);
    expect(await w.store.getUser(TARGET_UID)).not.toBeNull();
  });

  test('3c. service account JSON missing fields: 503 with code sa_parse', async () => {
    const w = await makeWorld({
      saEnv: {
        FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'x' }),
      },
    });
    const res = await deleteDevUser(w.env, TARGET_UID, DEV_AUTH, w.deps);
    expect(res.status).toBe(503);
    expect((res.payload as Record<string, unknown>).code).toBe('sa_parse');
    expect(await blockedLogs(w.store)).toHaveLength(1);
  });

  test('3d. token exchange 500: 503 with code sa_exchange AND a blocked audit entry', async () => {
    const w = await makeWorld({
      fetchImpl: (async (url: string) => {
        if (typeof url === 'string' && url.includes('oauth2.googleapis.com/token')) {
          return {
            ok: false,
            status: 500,
            json: async () => ({ error: 'internal' }),
          };
        }
        throw new Error(`unexpected fetch ${url}`);
      }) as unknown as typeof fetch,
    });
    const res = await deleteDevUser(w.env, TARGET_UID, DEV_AUTH, w.deps);
    expect(res.status).toBe(503);
    expect((res.payload as Record<string, unknown>).code).toBe('sa_exchange');
    const logs = await blockedLogs(w.store);
    expect(logs).toHaveLength(1);
    expect(String((logs[0] as any).data.details)).toContain('sa_exchange');
    expect(await w.store.getUser(TARGET_UID)).not.toBeNull();
  });

  test('3e. retry-branch 503 (partial marker, no D1 row) also writes a blocked audit entry', async () => {
    const w = await makeWorld({ saEnv: null, seedTarget: false });
    // The partial marker from an earlier attempt: D1 is gone, Auth pending.
    await w.store.createDeveloperLog('log-partial-1', {
      action: 'dev-user-delete-partial',
      developerUid: DEV_UID,
      developerUsername: 'dev',
      targetType: 'user',
      targetId: TARGET_UID,
      targetLabel: 'bob',
      details: JSON.stringify({ authDeleted: false, counts: null }),
      ts: new Date(NOW),
    });
    const res = await deleteDevUser(w.env, TARGET_UID, DEV_AUTH, w.deps);
    expect(res.status).toBe(503);
    expect((res.payload as Record<string, unknown>).code).toBe('sa_missing');
    expect(await blockedLogs(w.store)).toHaveLength(1);
  });

  test('3f. non-developer caller: 403 WITH a blocked audit entry; 401 probes are NOT logged', async () => {
    const w = await makeWorld();
    const res = await deleteDevUser(w.env, TARGET_UID, 'Bearer id-uid1', w.deps);
    expect(res.status).toBe(403);
    expect((res.payload as Record<string, unknown>).code).toBe('forbidden');
    const logs = await blockedLogs(w.store);
    expect(logs).toHaveLength(1);
    expect((logs[0] as any).data.developerUid).toBe('uid1');
    expect((logs[0] as any).data.targetId).toBe(TARGET_UID);
    expect(String((logs[0] as any).data.details)).toContain('forbidden');
    // 401 (no token / bad token): no audit entry is written.
    const w2 = await makeWorld();
    expect((await deleteDevUser(w2.env, TARGET_UID, null, w2.deps)).status).toBe(401);
    expect(
      (await deleteDevUser(w2.env, TARGET_UID, 'Bearer nope', w2.deps)).status
    ).toBe(401);
    expect(await blockedLogs(w2.store)).toHaveLength(0);
  });
});

function makeSaFetch(opts: {
  tokenOk: boolean;
  itkMode: 'ok' | 'not-found' | 'forbidden' | 'never';
}) {
  return (async (url: string, init?: any): Promise<any> => {
    if (typeof url === 'string' && url.includes('oauth2.googleapis.com/token')) {
      if (!opts.tokenOk) {
        return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'sa-access-token' }),
      };
    }
    if (typeof url === 'string' && url.includes('identitytoolkit.googleapis.com')) {
      if (opts.itkMode === 'never') return neverFetch(url);
      if (opts.itkMode === 'ok') {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (opts.itkMode === 'not-found') {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: { code: 400, message: 'USER_NOT_FOUND' } }),
        };
      }
      return {
        ok: false,
        status: 403,
        json: async () => ({ error: { code: 403, message: 'PERMISSION_DENIED' } }),
      };
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
}

describe('SPEC-DELUSER-FIX2 §6 test 7: seeded-store integration (acceptance)', () => {
  test('7a. clean target, Auth already gone: 200, rows gone, username freed, audit written', async () => {
    const w = await makeWorld({
      fetchImpl: makeSaFetch({ tokenOk: true, itkMode: 'not-found' }),
    });
    const res = await deleteDevUser(w.env, TARGET_UID, DEV_AUTH, w.deps);
    expect(res.status).toBe(200);
    const p = res.payload as Record<string, unknown>;
    expect(p.ok).toBe(true);
    expect(p.deleted).toBe(true);
    expect(p.authDeleted).toBe(true);
    expect(p.username).toBe('bob');
    // D1 rows gone.
    expect(await w.store.getUser(TARGET_UID)).toBeNull();
    expect(await w.store.getUsernameClaim(await sha256Hex('bob'))).toBeNull();
    // The username is freed: re-claiming it succeeds.
    const reclaim = await w.store.claimUsernameBundle(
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
    // The audit entry exists and matches the returned logId.
    const logs = await w.store.listDeveloperLogs(100);
    const entry = logs.find((l: any) => l.data.action === 'dev-user-deleted');
    expect(entry == null).toBe(false);
    expect((entry as any).id).toBe(p.logId);
    expect((entry as any).data.targetId).toBe(TARGET_UID);
  });

  test('7b. exchange fails: 503 + blocked audit + NOTHING deleted', async () => {
    const w = await makeWorld({
      fetchImpl: makeSaFetch({ tokenOk: false, itkMode: 'ok' }),
    });
    const res = await deleteDevUser(w.env, TARGET_UID, DEV_AUTH, w.deps);
    expect(res.status).toBe(503);
    expect((res.payload as Record<string, unknown>).code).toBe('sa_exchange');
    expect(await blockedLogs(w.store)).toHaveLength(1);
    expect(await w.store.getUser(TARGET_UID)).not.toBeNull();
    expect(await w.store.getUsernameClaim(await sha256Hex('bob'))).not.toBeNull();
  });

  test('7c. Auth 403: 502 partial + audit; retry with Auth healthy recovers to 200', async () => {
    const mode = { itk: 'forbidden' as 'forbidden' | 'ok' };
    const fetchImpl = (async (url: string, init?: any): Promise<any> => {
      if (typeof url === 'string' && url.includes('oauth2.googleapis.com/token')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: 'sa-access-token' }),
        };
      }
      if (typeof url === 'string' && url.includes('identitytoolkit.googleapis.com')) {
        if (mode.itk === 'ok') {
          return { ok: true, status: 200, json: async () => ({}) };
        }
        return {
          ok: false,
          status: 403,
          json: async () => ({ error: { code: 403, message: 'PERMISSION_DENIED' } }),
        };
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
    const w = await makeWorld({ fetchImpl });
    const first = await deleteDevUser(w.env, TARGET_UID, DEV_AUTH, w.deps);
    expect(first.status).toBe(502);
    expect(
      ((first.payload as Record<string, unknown>).partial as Record<string, unknown>)
        .d1Deleted
    ).toBe(true);
    expect(await w.store.getUser(TARGET_UID)).toBeNull();
    const logs = await w.store.listDeveloperLogs(100);
    expect(logs.some((l: any) => l.data.action === 'dev-user-delete-partial')).toBe(true);
    // Retry: Auth healthy now.
    mode.itk = 'ok';
    const retry = await deleteDevUser(w.env, TARGET_UID, DEV_AUTH, w.deps);
    expect(retry.status).toBe(200);
    expect((retry.payload as Record<string, unknown>).alreadyDeleted).toBe(true);
    expect((retry.payload as Record<string, unknown>).authDeleted).toBe(true);
    const logs2 = await w.store.listDeveloperLogs(100);
    expect(logs2.some((l: any) => l.data.action === 'dev-user-deleted')).toBe(true);
  });
});
