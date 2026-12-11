// SPEC-DELUSER-FIX2-1.0.0 §6 tests 1 + 8 — RED-first client tests.
// apiFetch must time out a hung request (and a hung getIdToken) with a
// machine-readable 'timeout' code; developerDeleteUser must forward the
// timeout and surface a server reason code. Each test FAILS on HEAD
// 8aa2159 (no timeout anywhere) and passes after the fix.
import { describe, expect, test } from 'bun:test';
import { ApiError, apiFetch } from '../src/services/apiClient';
import {
  developerDeleteUser,
  type DeveloperUserSummary,
} from '../src/services/developer';
import type { UserProfileRecord } from '../src/services/auth';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A never-resolving fetch / token call: the R1 hang, reproduced.
// Holds no timer, so a leaked call cannot keep the process alive.
const never = (() => new Promise(() => {})) as any;

function makeUser(overrides: Partial<DeveloperUserSummary>): DeveloperUserSummary {
  return {
    uid: 'uid2',
    username: 'bob',
    usernameLower: 'bob',
    displayName: 'Bob',
    isDeveloper: false,
    status: 'active',
    createdAt: null,
    rooms: [],
    roomsTotal: 0,
    ...overrides,
  };
}

function makeDeveloper(): UserProfileRecord {
  return {
    uid: 'uid9',
    username: 'dev',
    usernameLower: 'dev',
    displayName: 'Dev',
    isDeveloper: true,
    status: 'active',
    createdAt: null,
    updatedAt: null,
  };
}

// Guarded await: if the call never settles (the R1 hang), the test
// fails after the guard instead of hanging the suite.
async function expectSettles<T>(
  promise: Promise<T>,
  guardMs = 2000
): Promise<T> {
  const settled = await Promise.race([
    promise.then((v) => ({ done: true as const, v })),
    sleep(guardMs).then(() => ({ done: false as const })),
  ]);
  expect(settled.done).toBe(true);
  if (!settled.done) throw new Error('call never settled (guard)');
  return settled.v;
}

describe('SPEC-DELUSER-FIX2 §6 test 1: hung request times out (client)', () => {
  test('1a. hung DELETE fetch rejects with a timeout error carrying code timeout', async () => {
    const started = Date.now();
    let caught: unknown;
    try {
      await expectSettles(
        apiFetch('/api/dev/users/uid2', {
          method: 'DELETE',
          auth: 'none',
          timeoutMs: 100,
          fetchImpl: never as unknown as typeof fetch,
        })
      );
    } catch (e) {
      caught = e;
    }
    expect(Date.now() - started).toBeLessThan(1500);
    expect(caught instanceof ApiError).toBe(true);
    expect((caught as ApiError).code).toBe('timeout');
    expect((caught as Error).message).toContain('مهلة');
  });

  test('1b. hung getIdToken rejects with a timeout error carrying code timeout', async () => {
    const okFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })) as unknown as typeof fetch;
    let caught: unknown;
    try {
      await expectSettles(
        apiFetch('/api/dev/users/uid2', {
          method: 'DELETE',
          timeoutMs: 100,
          fetchImpl: okFetch,
          getIdToken: never,
        })
      );
    } catch (e) {
      caught = e;
    }
    expect(caught instanceof ApiError).toBe(true);
    expect((caught as ApiError).code).toBe('timeout');
  });

  test('1c. a fast fetch still succeeds under the default timeout', async () => {
    const okFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, deleted: true }),
    })) as unknown as typeof fetch;
    const res = await apiFetch('/api/dev/users/uid2', {
      method: 'DELETE',
      auth: 'none',
      fetchImpl: okFetch,
    });
    expect(res).toEqual({ ok: true, deleted: true });
  });

  test('1d. a slow-but-healthy fetch (under the timeout) still succeeds', async () => {
    const slowFetch = (async () => {
      await sleep(50);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }) as unknown as typeof fetch;
    const res = await apiFetch('/api/dev/users/uid2', {
      method: 'DELETE',
      auth: 'none',
      timeoutMs: 500,
      fetchImpl: slowFetch,
    });
    expect(res).toEqual({ ok: true });
  });
});

describe('SPEC-DELUSER-FIX2 §6 test 8: developerDeleteUser timeout + reason code', () => {
  test('8a. hung DELETE through developerDeleteUser rejects with code timeout', async () => {
    const started = Date.now();
    let caught: unknown;
    try {
      await expectSettles(
        developerDeleteUser(
          { targetUser: makeUser({}), developer: makeDeveloper() },
          {
            fetchImpl: never as unknown as typeof fetch,
            getIdToken: async () => 'id-token',
            timeoutMs: 100,
          } as any
        )
      );
    } catch (e) {
      caught = e;
    }
    expect(Date.now() - started).toBeLessThan(1500);
    expect(caught instanceof ApiError).toBe(true);
    expect((caught as ApiError).code).toBe('timeout');
  });

  test('8b. a 503-with-code payload surfaces the code and the Arabic reason', async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 503,
      json: async () => ({
        ok: false,
        error: 'خدمة حذف حسابات الدخول غير مهيأة حالياً.',
        code: 'sa_exchange',
      }),
    })) as unknown as typeof fetch;
    let caught: unknown;
    try {
      await developerDeleteUser(
        { targetUser: makeUser({}), developer: makeDeveloper() },
        { fetchImpl, getIdToken: async () => 'id-token' }
      );
    } catch (e) {
      caught = e;
    }
    expect(caught instanceof ApiError).toBe(true);
    expect((caught as Error).message).toContain(
      'خدمة حذف حسابات الدخول غير مهيأة حالياً.'
    );
    expect((caught as ApiError).code).toBe('sa_exchange');
    expect(
      ((caught as ApiError).payload as Record<string, unknown> | undefined)?.code
    ).toBe('sa_exchange');
  });
});
