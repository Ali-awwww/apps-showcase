import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  GOOGLE_REDIRECT_INTENT_KEY,
  handleGoogleRedirectResult,
  linkGoogleToCurrentAccount,
  loginWithGoogle,
  mapFirebaseAuthError,
  type GoogleRedirectStore,
} from '../src/services/auth';

function memoryStore(): GoogleRedirectStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

function fakeUser(overrides: Record<string, unknown> = {}) {
  return {
    uid: 'uid-1',
    email: 'ali@example.com',
    displayName: 'علي',
    providerData: [{ providerId: 'google.com' }],
    getIdToken: async () => 'token',
    ...overrides,
  } as never;
}

function firebaseError(code: string): Error {
  const err = new Error(`Firebase: Error (${code}).`);
  (err as unknown as { code: string }).code = code;
  return err;
}

describe('Google redirect flow (popup internal-error fix)', () => {
  test('no popup APIs remain in auth service', () => {
    const src = readFileSync('src/services/auth.ts', 'utf8');
    expect(src).not.toContain('signInWithPopup');
    expect(src).not.toContain('linkWithPopup');
    expect(src).toContain('signInWithRedirect');
    expect(src).toContain('linkWithRedirect');
    expect(src).toContain('getRedirectResult');
  });

  test('loginWithGoogle stores signin intent + return hash, starts redirect', async () => {
    const store = memoryStore();
    let started = false;
    const out = await loginWithGoogle({
      store,
      now: () => 1000,
      currentHash: () => '#/rooms',
      startSignInRedirect: async () => {
        started = true;
      },
    });
    expect(out).toBeNull();
    expect(started).toBe(true);
    const saved = JSON.parse(store.map.get(GOOGLE_REDIRECT_INTENT_KEY)!);
    expect(saved.intent).toBe('signin');
    expect(saved.returnHash).toBe('#/rooms');
    expect(saved.startedAt).toBe(1000);
  });

  test('loginWithGoogle start failure clears intent, Arabic internal-error', async () => {
    const store = memoryStore();
    await expect(
      loginWithGoogle({
        store,
        startSignInRedirect: async () => {
          throw firebaseError('auth/internal-error');
        },
      })
    ).rejects.toThrow('حدث خطأ داخلي في خدمة تسجيل الدخول');
    expect(store.map.has(GOOGLE_REDIRECT_INTENT_KEY)).toBe(false);
  });

  test('link stores link intent; already-linked short-circuits', async () => {
    const store = memoryStore();
    let startedWith: unknown = null;
    const user = fakeUser({ providerData: [{ providerId: 'password' }] });
    const out = await linkGoogleToCurrentAccount({
      store,
      currentHash: () => '#/account',
      currentUser: () => user,
      startLinkRedirect: async (u) => {
        startedWith = u;
      },
    });
    expect(out).toBe(false);
    expect(startedWith).toBe(user);
    expect(JSON.parse(store.map.get(GOOGLE_REDIRECT_INTENT_KEY)!).intent).toBe('link');

    const already = await linkGoogleToCurrentAccount({
      store: memoryStore(),
      currentUser: () => fakeUser(),
      startLinkRedirect: async () => {
        throw new Error('must not start');
      },
    });
    expect(already).toBe(true);
  });

  test('return with link intent: success, intent cleared, hash restored', async () => {
    const store = memoryStore();
    store.setItem(
      GOOGLE_REDIRECT_INTENT_KEY,
      JSON.stringify({ intent: 'link', returnHash: '#/account', startedAt: 1000 })
    );
    let restored = '';
    const outcome = await handleGoogleRedirectResult({
      store,
      now: () => 2000,
      restoreHash: (h) => {
        restored = h;
      },
      getResult: async () => ({ user: fakeUser() }),
    });
    expect(outcome?.status).toBe('success');
    expect(outcome?.intent).toBe('link');
    expect(outcome?.message).toContain('تم ربط Google');
    expect(restored).toBe('#/account');
    expect(store.map.has(GOOGLE_REDIRECT_INTENT_KEY)).toBe(false);
  });

  test('return with signin intent completes profile claim for new user', async () => {
    const store = memoryStore();
    store.setItem(
      GOOGLE_REDIRECT_INTENT_KEY,
      JSON.stringify({ intent: 'signin', returnHash: '#/rooms', startedAt: 1000 })
    );
    let profileReads = 0;
    const fetchImpl = (async (url: string) => {
      const path = String(url);
      if (path.includes('/api/users/me')) {
        profileReads++;
        if (profileReads === 1) {
          return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            profile: { uid: 'uid-1', username: 'ali', displayName: 'علي', isDeveloper: false, status: 'active' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const outcome = await handleGoogleRedirectResult({
      store,
      now: () => 2000,
      getResult: async () => ({ user: fakeUser() }),
      fetchImpl,
      getIdToken: async () => 'token',
    });
    expect(outcome?.status).toBe('success');
    expect(outcome?.profile?.username).toBe('ali');
  });

  test('return error with intent maps to Arabic; without intent is silent', async () => {
    const store = memoryStore();
    store.setItem(
      GOOGLE_REDIRECT_INTENT_KEY,
      JSON.stringify({ intent: 'link', returnHash: '#/account', startedAt: 1000 })
    );
    const outcome = await handleGoogleRedirectResult({
      store,
      now: () => 2000,
      getResult: async () => {
        throw firebaseError('auth/credential-already-in-use');
      },
    });
    expect(outcome?.status).toBe('error');
    expect(outcome?.message).toContain('مرتبط بحساب آخر');

    const silent = await handleGoogleRedirectResult({
      store: memoryStore(),
      getResult: async () => {
        throw firebaseError('auth/internal-error');
      },
    });
    expect(silent).toBeNull();
  });

  test('no result: fresh intent = cancelled, stale/no intent = null', async () => {
    const store = memoryStore();
    store.setItem(
      GOOGLE_REDIRECT_INTENT_KEY,
      JSON.stringify({ intent: 'signin', returnHash: '', startedAt: 1000 })
    );
    const cancelled = await handleGoogleRedirectResult({
      store,
      now: () => 2000,
      getResult: async () => null,
    });
    expect(cancelled?.status).toBe('cancelled');
    expect(cancelled?.message).toContain('لم يكتمل تسجيل الدخول');

    const staleStore = memoryStore();
    staleStore.setItem(
      GOOGLE_REDIRECT_INTENT_KEY,
      JSON.stringify({ intent: 'signin', returnHash: '', startedAt: 0 })
    );
    const stale = await handleGoogleRedirectResult({
      store: staleStore,
      now: () => 31 * 60 * 1000,
      getResult: async () => null,
    });
    expect(stale).toBeNull();
    expect(staleStore.map.has(GOOGLE_REDIRECT_INTENT_KEY)).toBe(false);

    const ordinary = await handleGoogleRedirectResult({
      store: memoryStore(),
      getResult: async () => null,
    });
    expect(ordinary).toBeNull();
  });

  test('Arabic mapping for Google redirect error codes', () => {
    for (const code of [
      'auth/internal-error',
      'auth/unauthorized-domain',
      'auth/credential-already-in-use',
      'auth/provider-already-linked',
      'auth/web-storage-unsupported',
    ]) {
      const mapped = mapFirebaseAuthError(firebaseError(code));
      expect(mapped.code).toBe(code);
      expect(mapped.message).not.toContain('Firebase: Error');
      expect(/[؀-ۿ]/.test(mapped.message)).toBe(true);
    }
  });
});
