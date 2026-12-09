// SPEC-CHATAPI-1.0.0 §9 F6 / §12 SC15 — honest account message: a
// profile READ FAILURE (network/quota/database) is NOT evidence the
// profile is missing. The session must say so honestly, with a retry
// button only — never the incomplete message, never a delete button.
// A genuinely missing profile keeps the incomplete message + the
// repair-or-delete options, unchanged.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  isAuthenticatedSession,
  isOrphanSession,
  loginWithUsername,
  subscribeAuthSession,
  type AuthSessionState,
  type UserProfileRecord,
} from '../src/services/auth';
import { AuthGatePanel } from '../src/components/AuthGatePanel';

export const HONEST_LOAD_FAILED_MESSAGE =
  'تعذّر تحميل بيانات حسابك حالياً. تحقق من الاتصال ثم أعد المحاولة.';

function makeProfile(uid: string): UserProfileRecord {
  return {
    uid,
    username: 'ali',
    usernameLower: 'ali',
    displayName: 'علي أبو معاذ',
    isDeveloper: false,
    status: 'active',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

interface FakeWatcher {
  emitUser: (user: { uid: string; displayName?: string | null } | null) => void;
  emitProfile: (profile: UserProfileRecord | null) => void;
  emitProfileError: () => void;
  listenProfileCalls: () => number;
  states: AuthSessionState[];
  unsub: () => void;
}

function startWatcher(): FakeWatcher {
  const states: AuthSessionState[] = [];
  let authCb: (user: { uid: string; displayName?: string | null } | null) => void = () => {};
  let profileCb: (profile: UserProfileRecord | null) => void = () => {};
  let profileErrCb: () => void = () => {};
  let listenCalls = 0;
  const unsub = subscribeAuthSession((s) => states.push(s), {
    listenAuthState: (cb) => {
      authCb = cb;
      return () => {};
    },
    listenProfile: (_uid, onProfile, onError) => {
      listenCalls++;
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
    listenProfileCalls: () => listenCalls,
    states,
    unsub,
  };
}

describe('F6 — profile read failure is not an incomplete account', () => {
  test('a snapshot error delivers the honest message, never the orphan state', async () => {
    const w = startWatcher();
    try {
      w.emitUser({ uid: 'uid1', displayName: 'علي' });
      w.emitProfileError();
      await new Promise((r) => setTimeout(r, 0));
      const failed = w.states.at(-1)!;
      expect(failed.authReady).toBe(true);
      expect(failed.user?.uid).toBe('uid1');
      expect(failed.profile).toBeNull();
      expect(failed.isOrphanAccount).toBe(false);
      expect(failed.isProfileLoadFailed).toBe(true);
      expect(failed.profileError).toBe(HONEST_LOAD_FAILED_MESSAGE);
      expect(isOrphanSession(failed)).toBe(false);
      expect(isAuthenticatedSession(failed)).toBe(false);

      const html = renderToStaticMarkup(
        createElement(AuthGatePanel, { authSession: failed })
      );
      expect(html).toContain('data-profile-load-failed-alert="true"');
      expect(html).toContain(HONEST_LOAD_FAILED_MESSAGE);
      expect(html).toContain('إعادة المحاولة');
      // No incomplete message, no delete button, no re-register offer.
      expect(html).not.toContain('data-incomplete-account-alert="true"');
      expect(html).not.toContain('احذف حسابي غير المكتمل وأعد التسجيل');
      expect(html).not.toContain('غير مكتملة');
    } finally {
      w.unsub();
    }
  });

  test('retry re-attempts the same read (no sign-out, no delete) and recovers', async () => {
    const w = startWatcher();
    try {
      w.emitUser({ uid: 'uid1', displayName: 'علي' });
      w.emitProfileError();
      await new Promise((r) => setTimeout(r, 0));
      expect(w.listenProfileCalls()).toBe(1);
      const failed = w.states.at(-1)!;
      expect(typeof failed.retryProfileLoad).toBe('function');
      failed.retryProfileLoad!();
      expect(w.listenProfileCalls()).toBe(2);
      w.emitProfile(makeProfile('uid1'));
      await new Promise((r) => setTimeout(r, 0));
      const settled = w.states.at(-1)!;
      expect(settled.profile?.username).toBe('ali');
      expect(settled.isOrphanAccount).toBe(false);
      expect(settled.isProfileLoadFailed).toBeFalsy();
      expect(isAuthenticatedSession(settled)).toBe(true);
    } finally {
      w.unsub();
    }
  });

  test('a genuinely missing profile still keeps the incomplete message + delete option', async () => {
    const w = startWatcher();
    try {
      w.emitUser({ uid: 'uid1', displayName: 'علي' });
      w.emitProfile(null);
      await new Promise((r) => setTimeout(r, 0));
      const orphan = w.states.at(-1)!;
      expect(orphan.isOrphanAccount).toBe(true);
      expect(orphan.isProfileLoadFailed).toBeFalsy();
      expect(orphan.profileError).toContain('غير مكتملة');
      expect(isOrphanSession(orphan)).toBe(true);
      const html = renderToStaticMarkup(
        createElement(AuthGatePanel, { authSession: orphan })
      );
      expect(html).toContain('data-incomplete-account-alert="true"');
      expect(html).toContain('احذف حسابي غير المكتمل وأعد التسجيل');
    } finally {
      w.unsub();
    }
  });
});

describe('F6 — login path: a failed profile read is honest, not incomplete', () => {
  test('loginWithUsername throws the honest message when fetchProfile fails', async () => {
    let err: any = null;
    try {
      await loginWithUsername(
        { username: 'ali', password: 'password123' },
        {
          signInAuthUser: async () => ({ uid: 'uid1' }),
          fetchProfile: async () => {
            throw new Error('resource-exhausted');
          },
          signOutUser: async () => {},
          clearLocalCaches: () => {},
        }
      );
    } catch (e) {
      err = e;
    }
    expect(err).not.toBeNull();
    expect(err.message).toBe(HONEST_LOAD_FAILED_MESSAGE);
    expect(err.isIncompleteAccount).toBe(false);
  });
});
