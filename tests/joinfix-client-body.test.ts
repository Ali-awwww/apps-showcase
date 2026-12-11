// SPEC-JOINCODE-1.0.0 — the client API-path POST bodies for the unified
// endpoint: the direct-join call MUST carry `roomCode` (the 11:41 fix,
// now in joinRoomByCode), and the code-less join-request call MUST NOT
// carry `roomCode` at all. The old contract tests
// (tests/d1-new-endpoints.test.ts:461-492) call the server handler
// directly with {roomCode}, so the suite passed while the shipped
// client POSTed {code} and always 400'd in production — this file
// guards the client side of that contract.
// Mock pattern follows tests/chatapi-fix1-client-auth.test.ts: snapshot
// the real module first, mock ../src/lib/firebase, restore in afterAll
// (mock.module is process-global and mock.restore() does not un-mock).
import { afterAll, describe, expect, mock, test } from 'bun:test';

const realFirebase: Record<string, unknown> = {
  ...(await import('../src/lib/firebase')),
};

// Fake signed-in user so requireAuthenticatedUid + getIdToken succeed.
const fakeAuth: {
  currentUser: { uid: string; getIdToken: () => Promise<string> } | null;
  authStateReady: () => Promise<void>;
} = {
  currentUser: {
    uid: 'user_1',
    getIdToken: async () => 'test-id-token',
  },
  authStateReady: async () => {},
};

mock.module('../src/lib/firebase', () => ({
  auth: fakeAuth,
  db: {},
}));

const { joinRoomByCode, submitJoinRequest } = await import(
  '../src/services/rooms'
);

afterAll(() => {
  mock.module('../src/lib/firebase', () => realFirebase);
});

function mockFetchJson(status: number, payload: Record<string, unknown>) {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (
    url: string,
    init?: RequestInit
  ) => {
    capturedUrl = url;
    capturedInit = init;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
    };
  }) as unknown as typeof fetch;
  return {
    restore: () => {
      globalThis.fetch = originalFetch;
    },
    captured: () => ({ url: capturedUrl, init: capturedInit }),
  };
}

describe('JOINFIX — client join POST bodies carry (or omit) roomCode', () => {
  test('joinRoomByCode (API path) POSTs {roomCode} and no `code`', async () => {
    const m = mockFetchJson(201, {
      ok: true,
      kind: 'joined',
      memberId: 'm9',
      room: { id: 'room_1', name: 'غرفة الاختبار' },
    });
    try {
      const result = await joinRoomByCode('room_1', 'AB12CD34', 'علي');
      expect(m.captured().url).toBe('/api/rooms/room_1/join-requests');
      expect(m.captured().init?.method).toBe('POST');
      const body = JSON.parse(String(m.captured().init?.body)) as Record<
        string,
        unknown
      >;
      expect(body.roomCode).toBe('AB12CD34');
      expect('code' in body).toBe(false);
      expect(body.name).toBe('علي');
      expect(result).toEqual({
        kind: 'joined',
        memberId: 'm9',
        room: { id: 'room_1', name: 'غرفة الاختبار' },
      });
    } finally {
      m.restore();
    }
  });

  test('submitJoinRequest (code-less) POSTs no `roomCode` and no `code`', async () => {
    const m = mockFetchJson(201, {
      ok: true,
      kind: 'pending',
      requestId: 'req_1',
    });
    try {
      const result = await submitJoinRequest('room_1', 'علي');
      expect(m.captured().url).toBe('/api/rooms/room_1/join-requests');
      expect(m.captured().init?.method).toBe('POST');
      const body = JSON.parse(String(m.captured().init?.body)) as Record<
        string,
        unknown
      >;
      expect('roomCode' in body).toBe(false);
      expect('code' in body).toBe(false);
      expect(body.name).toBe('علي');
      expect(result).toEqual({ kind: 'pending', requestId: 'req_1' });
    } finally {
      m.restore();
    }
  });
});
