// Requirement D — orphan flicker during registration (SPEC-SCR §3.5).
// TDD RED: written against the intended API before the fix exists.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthGatePanel } from '../src/components/AuthGatePanel';
import {
  beginAccountRegistration,
  endAccountRegistration,
  isAccountRegistrationInFlight,
  isOrphanSession,
  registerAccount,
  subscribeAuthSession,
  type AuthSessionState,
  type UserProfileRecord,
} from '../src/services/auth';

function makeProfile(
  overrides: Partial<UserProfileRecord> & { uid: string }
): UserProfileRecord {
  return {
    username: 'sanad',
    usernameLower: 'sanad',
    displayName: 'سند',
    isDeveloper: false,
    status: 'active',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeSession(
  overrides: Partial<AuthSessionState>
): AuthSessionState {
  return {
    authReady: true,
    user: null,
    profile: null,
    ...overrides,
  };
}

describe('registration in-flight flag (SPEC-SCR §3.5.3)', () => {
  test('the flag is per uid and clears', () => {
    const uid = 'uid_sanad_flag';
    expect(isAccountRegistrationInFlight(uid)).toBe(false);
    beginAccountRegistration(uid);
    expect(isAccountRegistrationInFlight(uid)).toBe(true);
    expect(isAccountRegistrationInFlight('uid_other')).toBe(false);
    endAccountRegistration(uid);
    expect(isAccountRegistrationInFlight(uid)).toBe(false);
  });

  test('isOrphanSession is false while registration is in flight, true for a genuinely missing profile', () => {
    const creating = makeSession({
      user: { uid: 'uid_1', displayName: null } as never,
      profile: null,
      isOrphanAccount: false,
      isCreatingAccount: true,
    });
    expect(isOrphanSession(creating)).toBe(false);
    const genuine = makeSession({
      user: { uid: 'uid_1', displayName: null } as never,
      profile: null,
      isOrphanAccount: true,
    });
    expect(isOrphanSession(genuine)).toBe(true);
    const missingNoFlag = makeSession({
      user: { uid: 'uid_1', displayName: null } as never,
      profile: null,
    });
    expect(isOrphanSession(missingNoFlag)).toBe(true);
  });

  test('registerAccount marks the uid in flight during the transaction and clears it afterwards', async () => {
    const usersStore = new Map<string, Record<string, unknown>>();
    let inFlightDuringTx: boolean | null = null;
    const profile = await registerAccount(
      { username: 'sanad', displayName: 'سند', password: 'secret1' },
      {
        createAuthUser: async () => ({
          uid: 'uid_sanad',
          deleteUser: async () => {},
        }),
        clearLocalCaches: () => {},
        runRegistrationTransaction: async (executor) => {
          inFlightDuringTx = isAccountRegistrationInFlight('uid_sanad');
          return executor({
            usernameExists: async () => false,
            setUsernameClaim: () => {},
            setUserProfile: (uid, data) => {
              usersStore.set(uid, data);
            },
          });
        },
      }
    );
    expect(inFlightDuringTx).toBe(true);
    expect(isAccountRegistrationInFlight('uid_sanad')).toBe(false);
    expect(profile.username).toBe('sanad');
    expect(usersStore.get('uid_sanad')).toBeTruthy();
  });

  test('registerAccount clears the flag when the transaction fails', async () => {
    let deleted = false;
    await expect(
      registerAccount(
        { username: 'sanad', displayName: 'سند', password: 'secret1' },
        {
          createAuthUser: async () => ({
            uid: 'uid_sanad_fail',
            deleteUser: async () => {
              deleted = true;
            },
          }),
          clearLocalCaches: () => {},
          runRegistrationTransaction: async () => {
            throw new Error('unavailable');
          },
        }
      )
    ).rejects.toThrow();
    expect(deleted).toBe(true);
    expect(isAccountRegistrationInFlight('uid_sanad_fail')).toBe(false);
  });
});

describe('subscribeAuthSession during registration (SPEC-SCR §3.5.4.1/3/4)', () => {
  interface FakeWatcher {
    emitUser: (user: { uid: string; displayName?: string | null } | null) => void;
    emitProfile: (profile: UserProfileRecord | null) => void;
    emitProfileError: () => void;
    states: AuthSessionState[];
    unsub: () => void;
  }

  function startWatcher(): FakeWatcher {
    const states: AuthSessionState[] = [];
    let authCb: (
      user: { uid: string; displayName?: string | null } | null
    ) => void = () => {};
    let profileCb: (profile: UserProfileRecord | null) => void = () => {};
    let profileErrCb: () => void = () => {};
    const unsub = subscribeAuthSession((s) => states.push(s), {
      listenAuthState: (cb) => {
        authCb = cb;
        return () => {};
      },
      listenProfile: (_uid, onProfile, onError) => {
        profileCb = onProfile;
        profileErrCb = onError;
        return () => {};
      },
      signOutSession: async () => {},
    });
    return {
      emitUser: (u) => authCb(u),
      emitProfile: (p) => profileCb(p),
      emitProfileError: () => profileErrCb(),
      states,
      unsub,
    };
  }

  test('registration window: Auth user exists, profile not yet written, then written — orphan is never declared', async () => {
    const w = startWatcher();
    beginAccountRegistration('uid_sanad');
    try {
      w.emitUser({ uid: 'uid_sanad' });
      // First snapshot: profile file does not exist YET (transaction in flight).
      w.emitProfile(null);
      await new Promise((r) => setTimeout(r, 0));
      expect(w.states.length).toBeGreaterThan(0);
      const creating = w.states.at(-1);
      expect(creating?.isCreatingAccount).toBe(true);
      expect(creating?.isOrphanAccount).toBe(false);
      expect(creating?.profileError).toBeNull();
      expect(isOrphanSession(creating)).toBe(false);
      // A snapshot error in the same window also never yields orphan.
      w.emitProfileError();
      await new Promise((r) => setTimeout(r, 0));
      expect(w.states.at(-1)?.isCreatingAccount).toBe(true);
      expect(w.states.at(-1)?.isOrphanAccount).toBe(false);

      // The transaction commits; the profile arrives.
      endAccountRegistration('uid_sanad');
      w.emitProfile(makeProfile({ uid: 'uid_sanad' }));
      await new Promise((r) => setTimeout(r, 0));
      const settled = w.states.at(-1);
      expect(settled?.profile?.username).toBe('sanad');
      expect(settled?.isOrphanAccount).toBe(false);
      expect(settled?.isCreatingAccount).toBeFalsy();
    } finally {
      endAccountRegistration('uid_sanad');
    }
    // No delivered state ever declared orphan.
    expect(w.states.some((s) => s.isOrphanAccount === true)).toBe(false);
    w.unsub();
  });

  test('genuinely incomplete account (no registration in flight) still declares orphan', async () => {
    const w = startWatcher();
    w.emitUser({ uid: 'uid_orphan' });
    w.emitProfile(null);
    await new Promise((r) => setTimeout(r, 0));
    const state = w.states.at(-1);
    expect(state?.isOrphanAccount).toBe(true);
    expect(state?.profileError).toBeTruthy();
    expect(isOrphanSession(state)).toBe(true);
    w.unsub();
  });

  test('once registration ends, a still-missing profile declares orphan', async () => {
    const w = startWatcher();
    beginAccountRegistration('uid_late');
    w.emitUser({ uid: 'uid_late' });
    w.emitProfile(null);
    await new Promise((r) => setTimeout(r, 0));
    expect(w.states.at(-1)?.isOrphanAccount).toBe(false);
    endAccountRegistration('uid_late');
    // A later snapshot still finds nothing: now it is genuinely missing.
    w.emitProfile(null);
    await new Promise((r) => setTimeout(r, 0));
    expect(w.states.at(-1)?.isOrphanAccount).toBe(true);
    w.unsub();
  });
});

describe('AuthGatePanel during registration (SPEC-SCR §3.5.3.1)', () => {
  test('registration in progress shows «جاري إنشاء الحساب...» and never the incomplete warning', () => {
    const html = renderToStaticMarkup(
      createElement(AuthGatePanel, {
        authSession: makeSession({
          user: { uid: 'uid_sanad', displayName: null } as never,
          profile: null,
          isCreatingAccount: true,
        }),
      })
    );
    expect(html).toContain('جاري إنشاء الحساب...');
    expect(html).not.toContain('بيانات هذا الحساب غير مكتملة');
    expect(html).not.toContain('احذف حسابي غير المكتمل');
  });

  test('genuine orphan still shows the warning with the delete + re-register flow', () => {
    const html = renderToStaticMarkup(
      createElement(AuthGatePanel, {
        authSession: makeSession({
          user: { uid: 'uid_orphan', displayName: null } as never,
          profile: null,
          isOrphanAccount: true,
          profileError: 'بيانات هذا الحساب غير مكتملة (ملف المستخدم غير موجود في قاعدة البيانات).',
        }),
      })
    );
    expect(html).toContain('بيانات هذا الحساب غير مكتملة');
    expect(html).toContain('احذف حسابي غير المكتمل وأعد التسجيل');
  });
});
