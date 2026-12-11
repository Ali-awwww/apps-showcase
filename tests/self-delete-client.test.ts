// SPEC-LAUNCH-ITEM3 §6 — client tests: deleteOwnAccount call shape +
// 409 rooms mapping, mirroring tests/deluser-client.test.ts.
import { describe, expect, test } from 'bun:test';
import {
  DeleteOwnAccountBlockedError,
  deleteOwnAccount,
} from '../src/services/account';

describe('deleteOwnAccount (SPEC-LAUNCH-ITEM3 §4)', () => {
  test('calls DELETE /api/account with no body and returns the result', async () => {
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
    const res = await deleteOwnAccount({
      fetchImpl,
      getIdToken: async () => 'id-token',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/account');
    expect(calls[0].init.method).toBe('DELETE');
    expect(calls[0].init.body).toBe(undefined);
    expect(calls[0].init.headers.Authorization).toBe('Bearer ' + 'id-token');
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
        error:
          'لا يمكن حذف هذا الحساب لأنه منشئ الغرف التالية: «Room One». احذف هذه الغرف أولاً ثم أعد المحاولة.',
        rooms: [{ id: 'room1', name: 'Room One' }],
      }),
    })) as unknown as typeof fetch;
    let caught: unknown;
    try {
      await deleteOwnAccount({
        fetchImpl,
        getIdToken: async () => 'id-token',
      });
    } catch (e) {
      caught = e;
    }
    expect(caught instanceof DeleteOwnAccountBlockedError).toBe(true);
    expect((caught as Error).message).toContain('Room One');
    expect((caught as DeleteOwnAccountBlockedError).rooms).toEqual([
      { id: 'room1', name: 'Room One' },
    ]);
  });

  test('a 409 without a rooms array still throws the blocked error with no rooms', async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        ok: false,
        error: 'لا يمكن حذف هذا الحساب لأنه منشئ غرف.',
      }),
    })) as unknown as typeof fetch;
    let caught: unknown;
    try {
      await deleteOwnAccount({
        fetchImpl,
        getIdToken: async () => 'id-token',
      });
    } catch (e) {
      caught = e;
    }
    expect(caught instanceof DeleteOwnAccountBlockedError).toBe(true);
    expect((caught as DeleteOwnAccountBlockedError).rooms).toEqual([]);
  });

  test('other errors pass through untouched', async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 503,
      json: async () => ({
        ok: false,
        error: 'خدمة حذف حسابات الدخول غير مهيأة حالياً.',
        code: 'sa_exchange',
      }),
    })) as unknown as typeof fetch;
    await expect(
      deleteOwnAccount({ fetchImpl, getIdToken: async () => 'id-token' })
    ).rejects.toThrow('خدمة حذف حسابات الدخول غير مهيأة حالياً.');
  });
});
