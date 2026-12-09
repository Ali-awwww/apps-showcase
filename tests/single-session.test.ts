// Requirement A — single session per account (SPEC-SCR §1).
// TDD RED: these tests are written against the intended API before the
// implementation exists, so they must FAIL until the service lands.
import {
  SESSION_EXPELLED_MESSAGE,
  SESSION_ID_LENGTH,
  clearLocalSessionId,
  compareSessionIds,
  generateSessionId,
  isSessionRotationInFlight,
  loginWithUsername,
  markSessionRotationFinished,
  markSessionRotationStarted,
  readLocalSessionId,
  registerAccount,
  rotateAccountSession,
  sessionStorageKey,
  storeLocalSessionId,
  subscribeAuthSession,
  type AuthSessionState,
  type SessionIdStore,
  type UserProfileRecord,
} from '../src/services/auth';

const SESSION_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeMemoryStore(): SessionIdStore & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get: (uid: string) => entries.get(sessionStorageKey(uid)) ?? null,
    set: (uid: string, id: string) => {
      entries.set(sessionStorageKey(uid), id);
    },
    remove: (uid: string) => {
      entries.delete(sessionStorageKey(uid));
    },
  };
}

function makeProfile(
  overrides: Partial<UserProfileRecord> & { uid: string }
): UserProfileRecord {
  return {
    username: 'user1',
    usernameLower: 'user1',
    displayName: 'مستخدم',
    isDeveloper: false,
    status: 'active',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('single session per account (SPEC-SCR §1)', () => {
  test('generateSessionId uses the room-code alphabet, default length 24, and differs every call', () => {
    expect(SESSION_ID_LENGTH).toBe(24);
    const a = generateSessionId();
    const b = generateSessionId();
    expect(a).toHaveLength(24);
    expect(b).toHaveLength(24);
    for (const ch of a) {
      expect(SESSION_ALPHABET).toContain(ch);
    }
    expect(a).not.toBe(b);
    expect(generateSessionId(8)).toHaveLength(8);
  });

  test('session ids are stored per uid under a versioned key', () => {
    expect(sessionStorageKey('uid_1')).toBe('apps_showcase_session_v1:uid_1');
    const store = makeMemoryStore();
    expect(readLocalSessionId('uid_1', store)).toBeNull();
    storeLocalSessionId('uid_1', 'AAAABBBBCCCCDDDDEEEEFFFF', store);
    expect(readLocalSessionId('uid_1', store)).toBe(
      'AAAABBBBCCCCDDDDEEEEFFFF'
    );
    expect(readLocalSessionId('uid_2', store)).toBeNull();
    clearLocalSessionId('uid_1', store);
    expect(readLocalSessionId('uid_1', store)).toBeNull();
  });

  test('compareSessionIds: keep on match or when either side is missing without a server id; adopt when only the server has one; expel on mismatch', () => {
    expect(compareSessionIds('AAA', 'AAA')).toBe('keep');
    expect(compareSessionIds(null, null)).toBe('keep');
    expect(compareSessionIds(undefined, undefined)).toBe('keep');
    expect(compareSessionIds(null, 'AAA')).toBe('keep');
    expect(compareSessionIds(undefined, 'AAA')).toBe('keep');
    expect(compareSessionIds('AAA', null)).toBe('adopt');
    expect(compareSessionIds('AAA', undefined)).toBe('adopt');
    expect(compareSessionIds('AAA', 'BBB')).toBe('expel');
    expect(compareSessionIds('BBB', 'AAA')).toBe('expel');
  });

  test('rotation in-flight flag is per uid and clears', () => {
    expect(isSessionRotationInFlight('uid_1')).toBe(false);
    markSessionRotationStarted('uid_1');
    expect(isSessionRotationInFlight('uid_1')).toBe(true);
    expect(isSessionRotationInFlight('uid_2')).toBe(false);
    markSessionRotationFinished('uid_1');
    expect(isSessionRotationInFlight('uid_1')).toBe(false);
  });

  test('rotateAccountSession stores the new id locally BEFORE writing it to the server, and a second rotation changes it', async () => {
    const store = makeMemoryStore();
    const serverWrites: Array<Record<string, unknown>> = [];
    let order: string[] = [];
    const deps = {
      sessionStore: store,
      updateUserDoc: async (uid: string, patch: Record<string, unknown>) => {
        order.push('server-write');
        serverWrites.push(patch);
        expect(uid).toBe('uid_1');
      },
    };
    const first = await rotateAccountSession('uid_1', {
      ...deps,
      generateId: () => 'AAAAAAAAAAAAAAAAAAAAAAAA',
    });
    expect(first).toBe('AAAAAAAAAAAAAAAAAAAAAAAA');
    expect(readLocalSessionId('uid_1', store)).toBe(first);
    expect(serverWrites).toHaveLength(1);
    expect(serverWrites[0]?.activeSessionId).toBe(first);
    expect(serverWrites[0]?.updatedAt).toBeTruthy();

    const second = await rotateAccountSession('uid_1', {
      ...deps,
      generateId: () => 'BBBBBBBBBBBBBBBBBBBBBBBB',
    });
    expect(second).toBe('BBBBBBBBBBBBBBBBBBBBBBBB');
    expect(second).not.toBe(first);
    expect(readLocalSessionId('uid_1', store)).toBe(second);
    expect(serverWrites).toHaveLength(2);
    expect(serverWrites[1]?.activeSessionId).toBe(second);
    expect(order).toEqual(['server-write', 'server-write']);
  });

  test('rotateAccountSession failure clears the locally stored id and rejects', async () => {
    const store = makeMemoryStore();
    storeLocalSessionId('uid_1', 'OLDOLDOLDOLDOLDOLDOLDOL', store);
    await expect(
      rotateAccountSession('uid_1', {
        sessionStore: store,
        generateId: () => 'CCCCCCCCCCCCCCCCCCCCCCCC',
        updateUserDoc: async () => {
          throw new Error('permission-denied');
        },
      })
    ).rejects.toThrow();
    expect(readLocalSessionId('uid_1', store)).toBeNull();
    expect(isSessionRotationInFlight('uid_1')).toBe(false);
  });

  test('loginWithUsername rotates the session id on explicit sign-in', async () => {
    const store = makeMemoryStore();
    const serverWrites: Array<Record<string, unknown>> = [];
    const profile = await loginWithUsername(
      { username: 'user1', password: 'secret1' },
      {
        signInAuthUser: async () => ({ uid: 'uid_1' }),
        fetchProfile: async () => makeProfile({ uid: 'uid_1' }),
        clearLocalCaches: () => {},
        sessionStore: store,
        generateSessionIdFn: () => 'DDDDDDDDDDDDDDDDDDDDDDDD',
        updateUserDoc: async (_uid, patch) => {
          serverWrites.push(patch);
        },
      }
    );
    expect(profile.uid).toBe('uid_1');
    expect(readLocalSessionId('uid_1', store)).toBe(
      'DDDDDDDDDDDDDDDDDDDDDDDD'
    );
    expect(serverWrites).toHaveLength(1);
    expect(serverWrites[0]?.activeSessionId).toBe(
      'DDDDDDDDDDDDDDDDDDDDDDDD'
    );
  });

  test('loginWithUsername rotation failure does not block sign-in (rules may lag the deploy): login succeeds, no stale local id left', async () => {
    const store = makeMemoryStore();
    let signedOut = false;
    const profile = await loginWithUsername(
      { username: 'user1', password: 'secret1' },
      {
        signInAuthUser: async () => ({ uid: 'uid_1' }),
        fetchProfile: async () => makeProfile({ uid: 'uid_1' }),
        clearLocalCaches: () => {},
        signOutUser: async () => {
          signedOut = true;
        },
        sessionStore: store,
        generateSessionIdFn: () => 'EEEEEEEEEEEEEEEEEEEEEEEE',
        updateUserDoc: async () => {
          throw new Error('permission-denied');
        },
      }
    );
    expect(profile.uid).toBe('uid_1');
    expect(signedOut).toBe(false);
    expect(readLocalSessionId('uid_1', store)).toBeNull();
  });

  test('registerAccount rotates the session after the profile transaction (best-effort: registration succeeds even if the session write fails)', async () => {
    const store = makeMemoryStore();
    const usersStore = new Map<string, Record<string, unknown>>();
    const serverWrites: Array<Record<string, unknown>> = [];
    const profile = await registerAccount(
      { username: 'user1', displayName: 'مستخدم', password: 'secret1' },
      {
        createAuthUser: async () => ({
          uid: 'uid_new',
          deleteUser: async () => {},
        }),
        clearLocalCaches: () => {},
        sessionStore: store,
        generateSessionIdFn: () => 'FFFFFFFFFFFFFFFFFFFFFFFF',
        updateUserDoc: async (_uid, patch) => {
          serverWrites.push(patch);
        },
        runRegistrationTransaction: async (executor) =>
          executor({
            usernameExists: async () => false,
            setUsernameClaim: () => {},
            setUserProfile: (uid, data) => {
              usersStore.set(uid, data);
            },
          }),
      }
    );
    expect(profile.uid).toBe('uid_new');
    expect(usersStore.get('uid_new')).toBeTruthy();
    expect(serverWrites).toHaveLength(1);
    expect(serverWrites[0]?.activeSessionId).toBe(
      'FFFFFFFFFFFFFFFFFFFFFFFF'
    );
    expect(readLocalSessionId('uid_new', store)).toBe(
      'FFFFFFFFFFFFFFFFFFFFFFFF'
    );
    expect(profile.activeSessionId).toBe('FFFFFFFFFFFFFFFFFFFFFFFF');
  });
});

describe('subscribeAuthSession single-session watcher (SPEC-SCR §1)', () => {
  interface FakeWatcher {
    emitUser: (user: { uid: string; displayName?: string | null } | null) => void;
    emitProfile: (profile: UserProfileRecord | null) => void;
    emitProfileError: () => void;
    states: AuthSessionState[];
    signOutCalls: number;
    unsub: () => void;
  }

  function startWatcher(store: SessionIdStore): FakeWatcher {
    const states: AuthSessionState[] = [];
    let signOutCalls = 0;
    let authCb: (
      user: { uid: string; displayName?: string | null } | null
    ) => void = () => {};
    let profileCb: (profile: UserProfileRecord | null) => void = () => {};
    let profileErrCb: () => void = () => {};
    const unsub = subscribeAuthSession((s) => states.push(s), {
      sessionStore: store,
      listenAuthState: (cb) => {
        authCb = cb;
        return () => {};
      },
      listenProfile: (_uid, onProfile, onError) => {
        profileCb = onProfile;
        profileErrCb = onError;
        return () => {};
      },
      signOutSession: async () => {
        signOutCalls++;
      },
    });
    return {
      emitUser: (u) => authCb(u),
      emitProfile: (p) => profileCb(p),
      emitProfileError: () => profileErrCb(),
      states,
      get signOutCalls() {
        return signOutCalls;
      },
      unsub,
    };
  }

  test('two logins, same account: the second rotation expels the first session with the exact message', async () => {
    const store = makeMemoryStore();
    const w = startWatcher(store);
    w.emitUser({ uid: 'uid_1' });
    // First login adopted the server id.
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'AAA' }));
    expect(readLocalSessionId('uid_1', store)).toBe('AAA');
    expect(w.states.at(-1)?.profile?.activeSessionId).toBe('AAA');
    expect(w.states.at(-1)?.isOrphanAccount).toBe(false);

    // A second login elsewhere rotates the server id.
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'BBB' }));
    // signOut is awaited inside the watcher; let it settle.
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(1);
    const expelled = w.states.at(-1);
    expect(expelled?.user).toBeNull();
    expect(expelled?.profile).toBeNull();
    expect(expelled?.isSessionExpelled).toBe(true);
    expect(expelled?.profileError).toBe(SESSION_EXPELLED_MESSAGE);
    w.unsub();
  });

  test('reload / reopen without a sign-in call: same id, session kept, no sign-out', async () => {
    const store = makeMemoryStore();
    storeLocalSessionId('uid_1', 'AAA', store);
    const w = startWatcher(store);
    w.emitUser({ uid: 'uid_1' });
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'AAA' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(0);
    expect(w.states.at(-1)?.profile?.uid).toBe('uid_1');
    expect(w.states.at(-1)?.isSessionExpelled).toBeFalsy();
    // A second identical snapshot (reload) also keeps the session.
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'AAA' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(0);
    w.unsub();
  });

  test('no local id + server id present: adopted, no sign-out', async () => {
    const store = makeMemoryStore();
    const w = startWatcher(store);
    w.emitUser({ uid: 'uid_1' });
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'SERVER1' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(0);
    expect(readLocalSessionId('uid_1', store)).toBe('SERVER1');
    expect(w.states.at(-1)?.profile?.uid).toBe('uid_1');
    w.unsub();
  });

  test('no local id + no server id: nothing happens until the next explicit login', async () => {
    const store = makeMemoryStore();
    const w = startWatcher(store);
    w.emitUser({ uid: 'uid_1' });
    w.emitProfile(makeProfile({ uid: 'uid_1' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(0);
    expect(readLocalSessionId('uid_1', store)).toBeNull();
    expect(w.states.at(-1)?.profile?.uid).toBe('uid_1');
    w.unsub();
  });

  test('rotation in flight: a mismatched snapshot during our own login does not expel; after it lands, a further mismatch does', async () => {
    const store = makeMemoryStore();
    storeLocalSessionId('uid_1', 'NEWID', store);
    const w = startWatcher(store);
    w.emitUser({ uid: 'uid_1' });
    markSessionRotationStarted('uid_1');
    // Snapshot still shows the old server id while our write is in flight.
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'OLDID' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(0);
    expect(w.states.at(-1)?.profile?.uid).toBe('uid_1');
    markSessionRotationFinished('uid_1');
    // Our write landed; ids match now.
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'NEWID' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(0);
    // A later rotation elsewhere expels.
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'OTHER' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(1);
    expect(w.states.at(-1)?.isSessionExpelled).toBe(true);
    w.unsub();
  });

  test('orphan account: missing profile still declares orphan, never expelled', async () => {
    const store = makeMemoryStore();
    const w = startWatcher(store);
    w.emitUser({ uid: 'uid_1' });
    w.emitProfile(null);
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(0);
    const state = w.states.at(-1);
    expect(state?.isOrphanAccount).toBe(true);
    expect(state?.isSessionExpelled).toBeFalsy();
    expect(state?.profileError).toBeTruthy();
    w.unsub();
  });

  test('suspended account passes through unchanged (no expel, no orphan)', async () => {
    const store = makeMemoryStore();
    const w = startWatcher(store);
    w.emitUser({ uid: 'uid_1' });
    w.emitProfile(
      makeProfile({ uid: 'uid_1', status: 'suspended', activeSessionId: 'AAA' })
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(0);
    expect(w.states.at(-1)?.profile?.status).toBe('suspended');
    expect(w.states.at(-1)?.isOrphanAccount).toBe(false);
    w.unsub();
  });

  test('fix round (REVIEW N7): a second expel snapshot arriving before the sign-out completes signs out exactly once', async () => {
    const store = makeMemoryStore();
    storeLocalSessionId('uid_1', 'AAA', store);
    const w = startWatcher(store);
    w.emitUser({ uid: 'uid_1' });
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'AAA' }));
    // Two mismatched snapshots back to back — the second lands before
    // the first expulsion's async sign-out has settled.
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'BBB' }));
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'BBB' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.signOutCalls).toBe(1);
    const expelledStates = w.states.filter((s) => s.isSessionExpelled);
    expect(expelledStates.length).toBe(1);
    expect(expelledStates[0]?.profileError).toBe(SESSION_EXPELLED_MESSAGE);
    w.unsub();
  });

  test('after expulsion, the follow-up signed-out auth event does not overwrite the expelled message; a fresh sign-in resumes normally', async () => {
    const store = makeMemoryStore();
    storeLocalSessionId('uid_1', 'AAA', store);
    const w = startWatcher(store);
    w.emitUser({ uid: 'uid_1' });
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'AAA' }));
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'BBB' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.states.at(-1)?.isSessionExpelled).toBe(true);
    const countAfterExpel = w.states.length;
    w.emitUser(null);
    await new Promise((r) => setTimeout(r, 0));
    // No plain logged-out state overwrote the expelled message.
    expect(w.states.length).toBe(countAfterExpel);
    expect(w.states.at(-1)?.isSessionExpelled).toBe(true);
    // A fresh sign-in starts clean: an explicit login rotates the id
    // first (the new id is stored locally before the watcher sees it),
    // so the watcher sees matching ids and resumes normally.
    storeLocalSessionId('uid_1', 'BBB', store);
    w.emitUser({ uid: 'uid_1' });
    w.emitProfile(makeProfile({ uid: 'uid_1', activeSessionId: 'BBB' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(w.states.at(-1)?.isSessionExpelled).toBeFalsy();
    expect(w.states.at(-1)?.profile?.uid).toBe('uid_1');
    w.unsub();
  });
});
