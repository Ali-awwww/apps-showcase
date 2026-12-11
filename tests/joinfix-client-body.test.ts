// SPEC-JOINFIX-1.0.0 — regression test: the client API-path POST body
// for a join request must carry `roomCode`, the key the server handler
// reads (functions/api/_lib/rooms-api.ts submitJoinRequest). The old
// contract tests (tests/d1-new-endpoints.test.ts:461-492) call the server
// handler directly with {roomCode}, so the suite passed while the shipped
// client POSTed {code} and always 400'd in production.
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

const { submitJoinRequest } = await import('../src/services/rooms');

afterAll(() => {
  mock.module('../src/lib/firebase', () => realFirebase);
});

describe('JOINFIX — client join-request POST body carries roomCode', () => {
  test('submitJoinRequest (API path, no seam deps) POSTs {roomCode} and no `code`', async () => {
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
        ok: true,
        status: 201,
        json: async () => ({ requestId: 'req_1' }),
      };
    }) as unknown as typeof fetch;
    try {
      const result = await submitJoinRequest('room_1', 'AB12CD34', 'علي');
      expect(capturedUrl).toBe('/api/rooms/room_1/join-requests');
      expect(capturedInit?.method).toBe('POST');
      const body = JSON.parse(String(capturedInit?.body)) as Record<
        string,
        unknown
      >;
      expect(body.roomCode).toBe('AB12CD34');
      expect('code' in body).toBe(false);
      expect(body.name).toBe('علي');
      expect(result).toEqual({ kind: 'pending', requestId: 'req_1' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
