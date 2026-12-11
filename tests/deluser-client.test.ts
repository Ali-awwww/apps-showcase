// SPEC-DELUSER-1.0.0 §7.3 — client tests: developerDeleteUser guard +
// DELETE call shape + 409 rooms mapping, and the log-action mapping.
import { describe, expect, test } from 'bun:test';
import {
  DeveloperDeleteUserBlockedError,
  developerDeleteUser,
  fetchDeveloperDashboardData,
  formatDeveloperActionLabel,
  type DeveloperUserSummary,
} from '../src/services/developer';
import type { UserProfileRecord } from '../src/services/auth';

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

function makeDeveloper(overrides?: Partial<UserProfileRecord>): UserProfileRecord {
  return {
    uid: 'uid9',
    username: 'dev',
    usernameLower: 'dev',
    displayName: 'Dev',
    isDeveloper: true,
    status: 'active',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe('developerDeleteUser (SPEC-DELUSER §6.1)', () => {
  test('throws the developer guard without calling fetch (developer row)', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      throw new Error('must not be called');
    }) as unknown as typeof fetch;
    await expect(
      developerDeleteUser(
        {
          targetUser: makeUser({ uid: 'uid9', username: 'dev', isDeveloper: true }),
          developer: makeDeveloper(),
        },
        { fetchImpl, getIdToken: async () => 'id-token' }
      )
    ).rejects.toThrow('لا يمكن حذف حساب المطور نفسه.');
    expect(called).toBe(false);
  });

  test('throws the developer guard without calling fetch (own row)', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      throw new Error('must not be called');
    }) as unknown as typeof fetch;
    await expect(
      developerDeleteUser(
        { targetUser: makeUser({ uid: 'uid9' }), developer: makeDeveloper() },
        { fetchImpl, getIdToken: async () => 'id-token' }
      )
    ).rejects.toThrow('لا يمكن حذف حساب المطور نفسه.');
    expect(called).toBe(false);
  });

  test('calls DELETE /api/dev/users/<uid> with no body and returns the result', async () => {
    const calls: Array<{ url: string; init: any }> = [];
    const fetchImpl = (async (url: string, init?: any) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          deleted: true,
          uid: 'uid2',
          username: 'bob',
          counts: { users: 1 },
          authDeleted: true,
          logId: 'log1',
        }),
      };
    }) as unknown as typeof fetch;
    const res = await developerDeleteUser(
      { targetUser: makeUser({}), developer: makeDeveloper() },
      { fetchImpl, getIdToken: async () => 'id-token' }
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/dev/users/uid2');
    expect(calls[0].init.method).toBe('DELETE');
    expect(calls[0].init.body).toBe(undefined);
    expect(res).toEqual({
      uid: 'uid2',
      username: 'bob',
      counts: { users: 1 },
      authDeleted: true,
      logId: 'log1',
    });
  });

  test('maps a 409 payload’s rooms into the thrown error', async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        ok: false,
        error: 'لا يمكن حذف هذا الحساب لأنه منشئ الغرف التالية: «Room One». احذف هذه الغرف أولاً ثم أعد المحاولة.',
        rooms: [{ id: 'room1', name: 'Room One' }],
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
    expect(caught instanceof DeveloperDeleteUserBlockedError).toBe(true);
    expect((caught as Error).message).toContain('Room One');
    expect((caught as DeveloperDeleteUserBlockedError).rooms).toEqual([
      { id: 'room1', name: 'Room One' },
    ]);
  });
});

describe('fetchDeveloperDashboardData maps server rooms/roomsTotal (SPEC-DELUSER-ROOMS §D3)', () => {
  test('per-user rooms + role passthrough + roomsTotal preserved for "+N more"', async () => {
    const payload = {
      users: [
        {
          uid: 'uid1',
          username: 'alice',
          status: 'active',
          isDeveloper: false,
          createdAt: new Date(1000).toISOString(),
          rooms: [{ roomId: 'room1', roomName: 'Room One', role: 'creator' }],
          roomsTotal: 1,
        },
        {
          uid: 'uid2',
          username: 'bob',
          status: 'active',
          isDeveloper: false,
          createdAt: new Date(1000).toISOString(),
          rooms: [{ roomId: 'room1', roomName: 'Room One', role: 'member' }],
          // Capped list (1 shown) with a true total of 3: the panel
          // must still know there are 2 more rooms.
          roomsTotal: 3,
        },
        {
          uid: 'uid3',
          username: 'carol',
          status: 'active',
          isDeveloper: false,
          createdAt: new Date(1000).toISOString(),
          rooms: [],
          roomsTotal: 0,
        },
      ],
      rooms: [],
      logs: [],
      pagination: {},
    };
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      json: async () => payload,
    })) as unknown as typeof fetch;
    const data = await fetchDeveloperDashboardData({
      fetchImpl,
      getIdToken: async () => 'id-token',
    });
    const byUid = new Map(data.accounts.map((a) => [a.uid, a]));
    expect(byUid.get('uid1')!.rooms).toEqual([
      { roomId: 'room1', roomName: 'Room One', role: 'creator' },
    ]);
    expect(byUid.get('uid1')!.roomsTotal).toBe(1);
    expect(byUid.get('uid2')!.rooms).toEqual([
      { roomId: 'room1', roomName: 'Room One', role: 'member' },
    ]);
    expect(byUid.get('uid2')!.roomsTotal).toBe(3);
    expect(byUid.get('uid3')!.rooms).toEqual([]);
    expect(byUid.get('uid3')!.roomsTotal).toBe(0);
    // Room-name search works on the mapped rooms.
    expect(
      (await import('../src/services/developer')).filterDeveloperAccounts(
        data.accounts,
        'Room One'
      ).map((a) => a.uid)
    ).toEqual(['uid1', 'uid2']);
  });

  test('missing roomsTotal falls back to the rooms array length', async () => {
    const payload = {
      users: [
        {
          uid: 'uid1',
          username: 'alice',
          status: 'active',
          isDeveloper: false,
          createdAt: new Date(1000).toISOString(),
          rooms: [{ roomId: 'room1', roomName: 'Room One', role: 'member' }],
        },
      ],
      rooms: [],
      logs: [],
      pagination: {},
    };
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      json: async () => payload,
    })) as unknown as typeof fetch;
    const data = await fetchDeveloperDashboardData({
      fetchImpl,
      getIdToken: async () => 'id-token',
    });
    expect(data.accounts[0].roomsTotal).toBe(1);
  });
});

describe('delete_user log action (SPEC-DELUSER §6.1)', () => {
  test('formatDeveloperActionLabel(delete_user) is «حذف حساب»', () => {
    expect(formatDeveloperActionLabel('delete_user')).toBe('حذف حساب');
  });

  test('mapAction maps dev-user-deleted / dev-user-delete-partial to delete_user', async () => {
    const payload = {
      users: [],
      rooms: [],
      logs: [
        {
          id: 'l1',
          developerUid: 'uid9',
          developerUsername: 'dev',
          action: 'dev-user-deleted',
          targetType: 'user',
          targetId: 'uid2',
          targetLabel: 'bob',
          ts: new Date(1000).toISOString(),
        },
        {
          id: 'l2',
          developerUid: 'uid9',
          developerUsername: 'dev',
          action: 'dev-user-delete-partial',
          targetType: 'user',
          targetId: 'uid2',
          targetLabel: 'bob',
          ts: new Date(1001).toISOString(),
        },
      ],
      pagination: {},
    };
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      json: async () => payload,
    })) as unknown as typeof fetch;
    const data = await fetchDeveloperDashboardData({
      fetchImpl,
      getIdToken: async () => 'id-token',
    });
    expect(data.logs.map((l) => l.action)).toEqual([
      'delete_user',
      'delete_user',
    ]);
  });
});
