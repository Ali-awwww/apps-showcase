// SPEC-FIX1-1.0.0 defect 2 diagnosis step (4) — DOCUMENTATION only:
// with no signed-in user, the client services throw the SAME string
// ('يلزم تسجيل الدخول أولاً.') the server throws, without any fetch
// call. That is why the UI message alone could not localize the bug.
// No client fix is made in this round: the diagnosis proved the bug
// is server-side (verifyJwtRs256 rejected every real Firebase ID
// token), so the client services are left untouched.
// Mock pattern follows tests/room-page-layout.test.ts: snapshot the
// real module first, mock ../src/lib/firebase, restore in afterAll
// (mock.module is process-global and mock.restore() does not un-mock).
import { afterAll, describe, expect, mock, test } from 'bun:test';

const realFirebase: Record<string, unknown> = {
  ...(await import('../src/lib/firebase')),
};

// Mutable fake auth: currentUser starts null; tests flip it.
const fakeAuth: {
  currentUser: { getIdToken: () => Promise<string> } | null;
  authStateReady: () => Promise<void>;
} = {
  currentUser: null,
  authStateReady: async () => {},
};

mock.module('../src/lib/firebase', () => ({
  auth: fakeAuth,
  db: {},
}));

const { createBotToken } = await import('../src/services/botTokens');
const { registerWebhook, deleteWebhook } = await import('../src/services/webhooks');

afterAll(() => {
  mock.module('../src/lib/firebase', () => realFirebase);
});

describe('defect 2 (4) — client null-user path (same message, no fetch)', () => {
  test('createBotToken with no signed-in user throws without calling fetch', async () => {
    fakeAuth.currentUser = null;
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    await expect(createBotToken('رمز', ['room1'], { fetchImpl })).rejects.toThrow(
      'يلزم تسجيل الدخول أولاً.'
    );
    expect(called).toBe(false);
  });

  test('registerWebhook with no signed-in user throws without calling fetch', async () => {
    fakeAuth.currentUser = null;
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    await expect(
      registerWebhook('https://example.com/hook', ['room1'], 'خادمي', { fetchImpl })
    ).rejects.toThrow('يلزم تسجيل الدخول أولاً.');
    expect(called).toBe(false);
  });

  test('deleteWebhook with no signed-in user throws without calling fetch', async () => {
    fakeAuth.currentUser = null;
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    await expect(deleteWebhook('wh_1', { fetchImpl })).rejects.toThrow(
      'يلزم تسجيل الدخول أولاً.'
    );
    expect(called).toBe(false);
  });
});
