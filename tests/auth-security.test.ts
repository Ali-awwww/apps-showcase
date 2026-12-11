import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthGatePanel } from '../src/components/AuthGatePanel';
import { Navbar } from '../src/components/Navbar';
import { AccountPage } from '../src/pages/AccountPage';
import {
  AuthOperationError,
  deleteIncompleteAccount,
  isAuthenticatedSession,
  isDeveloperSession,
  isOrphanSession,
  loginWithUsername,
  registerAccount,
  usernameToHashId,
  type AuthSessionState,
  type UserProfileRecord,
} from '../src/services/auth';
import { FirestoreRulesEvaluator, simTimestamp } from './helpers/rulesEvaluator';

describe('Account Registration Atomicity & Login Security (Prompt 11 & 15)', () => {
  test('registerAccount checks username reservation inside runTransaction and aborts before writing if already taken', async () => {
    const existingHash = await usernameToHashId('taken_user');
    const usernamesStore = new Map<string, Record<string, unknown>>([
      [
        existingHash,
        {
          uid: 'existing-uid-1',
          username: 'taken_user',
          createdAt: new Date(),
        },
      ],
    ]);
    const usersStore = new Map<string, Record<string, unknown>>();

    let authDeleted = false;
    let usernameReadInsideTx = false;
    let writesAttempted = 0;

    await expect(
      registerAccount(
        {
          username: 'taken_user',
          displayName: 'مستخدم مكرر',
          password: 'password123',
        },
        {
          updateUserDoc: async () => {},
          createAuthUser: async () => ({
            uid: 'temp-auth-uid',
            deleteUser: async () => {
              authDeleted = true;
            },
          }),
          clearLocalCaches: () => {},
          runRegistrationTransaction: async (executor) =>
            executor({
              usernameExists: async (hashId) => {
                usernameReadInsideTx = true;
                return usernamesStore.has(hashId);
              },
              setUsernameClaim: (hashId, data) => {
                writesAttempted++;
                usernamesStore.set(hashId, data);
              },
              setUserProfile: (uid, data) => {
                writesAttempted++;
                usersStore.set(uid, data);
              },
            }),
        }
      )
    ).rejects.toThrow('مستخدم بالفعل');

    expect(usernameReadInsideTx).toBe(true);
    expect(writesAttempted).toBe(0);
    expect(usersStore.size).toBe(0);
    expect(authDeleted).toBe(true);
  });

  test('registerAccount never claims developer role for first or subsequent public registrants (Prompt 15)', async () => {
    const usernamesStore = new Map<string, Record<string, unknown>>();
    const usersStore = new Map<string, Record<string, unknown>>();

    const firstPublic = await registerAccount(
      {
        username: 'public_first',
        displayName: 'مستخدم أول',
        password: 'password123',
      },
      {
        updateUserDoc: async () => {},
        createAuthUser: async () => ({
          uid: 'uid-first-public',
          deleteUser: async () => {},
        }),
        clearLocalCaches: () => {},
        runRegistrationTransaction: async (executor) =>
          executor({
            usernameExists: async (hashId) => usernamesStore.has(hashId),
            setUsernameClaim: (hashId, data) => {
              usernamesStore.set(hashId, data);
            },
            setUserProfile: (uid, data) => {
              usersStore.set(uid, data);
            },
          }),
      }
    );

    expect(firstPublic.isDeveloper).toBe(false);
    expect(usersStore.get('uid-first-public')?.isDeveloper).toBe(false);

    const secondPublic = await registerAccount(
      {
        username: 'second_user',
        displayName: 'الثاني',
        password: 'password123',
      },
      {
        updateUserDoc: async () => {},
        createAuthUser: async () => ({
          uid: 'uid-second',
          deleteUser: async () => {},
        }),
        clearLocalCaches: () => {},
        runRegistrationTransaction: async (executor) =>
          executor({
            usernameExists: async (hashId) => usernamesStore.has(hashId),
            setUsernameClaim: (hashId, data) => {
              usernamesStore.set(hashId, data);
            },
            setUserProfile: (uid, data) => {
              usersStore.set(uid, data);
            },
          }),
      }
    );

    expect(secondPublic.isDeveloper).toBe(false);
    expect(usersStore.get('uid-second')?.isDeveloper).toBe(false);

    const authSource = readFileSync(
      new URL('../src/services/auth.ts', import.meta.url),
      'utf8'
    );
    expect(authSource).not.toContain('setDeveloperClaim');
    expect(authSource).not.toContain('developerClaimExists');
  });

  test('loginWithUsername closes fallback profile creation and signs out when user profile is missing', async () => {
    let signedOut = false;

    await expect(
      loginWithUsername(
        { username: 'orphan_user', password: 'password123' },
        {
          updateUserDoc: async () => {},
          signInAuthUser: async () => ({ uid: 'orphan-uid' }),
          fetchProfile: async () => null,
          signOutUser: async () => {
            signedOut = true;
          },
          clearLocalCaches: () => {},
        }
      )
    ).rejects.toThrow('غير مكتملة');

    expect(signedOut).toBe(true);

    const authSource = readFileSync(
      new URL('../src/services/auth.ts', import.meta.url),
      'utf8'
    );
    // SPEC-D1 S10: the repair is atomic server-side (the claim endpoint's
    // single-batch claimUsernameBundle), not a client Firestore
    // transaction — the pin follows the new path.
    expect(authSource).toContain('repairOrphanViaApi');
    expect(authSource).toContain("'/api/auth/claim-username'");
    expect(authSource).not.toContain('fallbackDisplayName');
  });

  test('loginWithUsername succeeds for pinned developer & active regular profile, and rejects suspended profile cleanly', async () => {
    const pinnedDeveloperProfile: UserProfileRecord = {
      uid: 'uid-ali-pinned',
      username: 'Developer_Ali',
      usernameLower: 'developer_ali',
      displayName: 'علي أبو معاذ',
      isDeveloper: true,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const devRes = await loginWithUsername(
      { username: 'Developer_Ali', password: 'secret' },
      {
        updateUserDoc: async () => {},
        signInAuthUser: async () => ({ uid: 'uid-ali-pinned' }),
        fetchProfile: async () => pinnedDeveloperProfile,
        clearLocalCaches: () => {},
      }
    );
    expect(devRes.uid).toBe('uid-ali-pinned');
    expect(devRes.isDeveloper).toBe(true);
    expect(
      isDeveloperSession({
        authReady: true,
        user: { uid: 'uid-ali-pinned' } as AuthSessionState['user'],
        profile: devRes,
        isOrphanAccount: false,
      })
    ).toBe(true);

    const activeProfile: UserProfileRecord = {
      uid: 'u1',
      username: 'ahmad',
      usernameLower: 'ahmad',
      displayName: 'أحمد',
      isDeveloper: false,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const res = await loginWithUsername(
      { username: 'ahmad', password: 'secret' },
      {
        updateUserDoc: async () => {},
        signInAuthUser: async () => ({ uid: 'u1' }),
        fetchProfile: async () => activeProfile,
        clearLocalCaches: () => {},
      }
    );
    expect(res.uid).toBe('u1');
    expect(res.isDeveloper).toBe(false);

    let suspendedSignedOut = false;
    await expect(
      loginWithUsername(
        { username: 'ahmad', password: 'secret' },
        {
          updateUserDoc: async () => {},
          signInAuthUser: async () => ({ uid: 'u1' }),
          fetchProfile: async () => ({ ...activeProfile, status: 'suspended' }),
          signOutUser: async () => {
            suspendedSignedOut = true;
          },
          clearLocalCaches: () => {},
        }
      )
    ).rejects.toThrow('تم إيقاف هذا الحساب');
    expect(suspendedSignedOut).toBe(true);
  });
});

describe('Orphan Account Repair, Unmasked Auth Session & Rules Compatibility (Prompt 14 & 15)', () => {
  test('new regular account registration passes published firestore.rules while isDeveloper: true is rejected', async () => {
    const evaluator = new FirestoreRulesEvaluator(
      path.resolve(import.meta.dirname, '..', 'firestore.rules')
    );
    const nowMs = 1700000000000;
    const ts = simTimestamp(nowMs);
    const uid = 'uid-regular-new';
    const hashId = await usernameToHashId('normal_user_1');
    const beforeDocs = new Map<string, Record<string, unknown>>();

    const usernameClaim = {
      uid,
      username: 'normal_user_1',
      createdAt: ts,
    };
    const regularProfile = {
      uid,
      username: 'normal_user_1',
      usernameLower: 'normal_user_1',
      displayName: 'مستخدم عادي',
      isDeveloper: false,
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
    };

    const regularBatch = [
      { op: 'create' as const, path: `usernames/${hashId}`, data: usernameClaim },
      { op: 'create' as const, path: `users/${uid}`, data: regularProfile },
    ];

    expect(
      evaluator.canCreate(
        beforeDocs,
        `usernames/${hashId}`,
        usernameClaim,
        { uid },
        regularBatch,
        nowMs
      )
    ).toBe(true);
    expect(
      evaluator.canCreate(
        beforeDocs,
        `users/${uid}`,
        regularProfile,
        { uid },
        regularBatch,
        nowMs
      )
    ).toBe(true);

    // Self-claiming isDeveloper: true on create or creating platformConfig/developer is rejected
    expect(
      evaluator.canCreate(
        beforeDocs,
        'platformConfig/developer',
        { uid, username: 'normal_user_1', createdAt: ts },
        { uid },
        [],
        nowMs
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        beforeDocs,
        `users/${uid}`,
        { ...regularProfile, isDeveloper: true },
        { uid },
        [],
        nowMs
      )
    ).toBe(false);
  });

  test('loginWithUsername repairs an orphan Auth account (missing users/{uid} & usernames/{hash}) strictly with isDeveloper: false', async () => {
    const usernamesStore = new Map<string, Record<string, unknown>>();
    const usersStore = new Map<string, Record<string, unknown>>();

    let signedOut = false;

    const repaired = await loginWithUsername(
      { username: 'Developer_Ali01', password: 'password123' },
      {
        updateUserDoc: async () => {},
        signInAuthUser: async () => ({
          uid: 'orphan-regular-uid',
          displayName: 'أحمد العادي',
        }),
        fetchProfile: async () => null,
        signOutUser: async () => {
          signedOut = true;
        },
        clearLocalCaches: () => {},
        runRepairTransaction: async (executor) =>
          executor({
            getUsernameClaim: async (hashId) => {
              const row = usernamesStore.get(hashId);
              return row ? { uid: String(row.uid) } : null;
            },
            getUserProfile: async (uid) =>
              (usersStore.get(uid) as UserProfileRecord | undefined) ?? null,
            setUsernameClaim: (hashId, data) => {
              usernamesStore.set(hashId, data);
            },
            setUserProfile: (uid, data) => {
              usersStore.set(uid, data);
            },
          }),
      }
    );

    const hashId = await usernameToHashId('developer_ali01');
    expect(signedOut).toBe(false);
    expect(repaired.uid).toBe('orphan-regular-uid');
    expect(repaired.username).toBe('Developer_Ali01');
    expect(repaired.displayName).toBe('أحمد العادي');
    expect(repaired.isDeveloper).toBe(false);
    expect(repaired.status).toBe('active');
    expect(usernamesStore.get(hashId)?.uid).toBe('orphan-regular-uid');
    expect(usersStore.get('orphan-regular-uid')?.isDeveloper).toBe(false);

    // Firestore Rules allow the orphan repair write batch (isDeveloper: false)
    const evaluator = new FirestoreRulesEvaluator(
      path.resolve(import.meta.dirname, '..', 'firestore.rules')
    );
    const nowMs = 1700000001000;
    const ts = simTimestamp(nowMs);
    const beforeDocs = new Map<string, Record<string, unknown>>([
      [
        'platformConfig/developer',
        { uid: 'uid-ali-pinned', username: 'Developer_Ali', createdAt: ts },
      ],
    ]);
    const repairClaim = {
      uid: 'orphan-regular-uid',
      username: 'Developer_Ali01',
      createdAt: ts,
    };
    const repairProfile = {
      uid: 'orphan-regular-uid',
      username: 'Developer_Ali01',
      usernameLower: 'developer_ali01',
      displayName: 'أحمد العادي',
      isDeveloper: false,
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
    };
    const repairBatch = [
      { op: 'create' as const, path: `usernames/${hashId}`, data: repairClaim },
      {
        op: 'create' as const,
        path: 'users/orphan-regular-uid',
        data: repairProfile,
      },
    ];
    expect(
      evaluator.canCreate(
        beforeDocs,
        `usernames/${hashId}`,
        repairClaim,
        { uid: 'orphan-regular-uid' },
        repairBatch,
        nowMs
      )
    ).toBe(true);
    expect(
      evaluator.canCreate(
        beforeDocs,
        'users/orphan-regular-uid',
        repairProfile,
        { uid: 'orphan-regular-uid' },
        repairBatch,
        nowMs
      )
    ).toBe(true);
  });

  test('loginWithUsername aborts repair cleanly with isIncompleteAccount if username claim belongs to another uid', async () => {
    const takenHash = await usernameToHashId('taken_by_other');
    let signedOut = false;
    let caughtError: unknown = null;

    try {
      await loginWithUsername(
        { username: 'taken_by_other', password: 'password123' },
        {
          updateUserDoc: async () => {},
          signInAuthUser: async () => ({ uid: 'orphan-uid-x' }),
          fetchProfile: async () => null,
          signOutUser: async () => {
            signedOut = true;
          },
          clearLocalCaches: () => {},
          runRepairTransaction: async (executor) =>
            executor({
              getUsernameClaim: async (id) =>
                id === takenHash ? { uid: 'different-uid' } : null,
              getUserProfile: async () => null,
              setUsernameClaim: () => {
                throw new Error('Should not write');
              },
              setUserProfile: () => {
                throw new Error('Should not write');
              },
            }),
        }
      );
    } catch (err) {
      caughtError = err;
    }

    expect(signedOut).toBe(true);
    expect(caughtError instanceof AuthOperationError).toBe(true);
    expect((caughtError as AuthOperationError).isIncompleteAccount).toBe(true);
    expect((caughtError as AuthOperationError).message).toContain(
      'بيانات هذا الحساب غير مكتملة'
    );
  });

  test('deleteIncompleteAccount removes orphan Auth user and refuses to delete a complete account', async () => {
    let deleted = false;
    let signedOut = false;

    await deleteIncompleteAccount(
      { username: 'Developer_Ali', password: 'password123' },
      {
        getCurrentUser: () => null,
        signInAuthUser: async () => ({
          uid: 'orphan-1',
          delete: async () => {
            deleted = true;
          },
        }),
        fetchProfile: async () => null,
        signOutUser: async () => {
          signedOut = true;
        },
        clearLocalCaches: () => {},
      }
    );

    expect(deleted).toBe(true);
    expect(signedOut).toBe(true);

    let completeDeleted = false;
    await expect(
      deleteIncompleteAccount(
        {},
        {
          getCurrentUser: () => ({
            uid: 'complete-1',
            delete: async () => {
              completeDeleted = true;
            },
          }),
          fetchProfile: async () => ({
            uid: 'complete-1',
            username: 'valid_user',
            usernameLower: 'valid_user',
            displayName: 'مستخدم مكتمل',
            isDeveloper: false,
            status: 'active',
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
          clearLocalCaches: () => {},
        }
      )
    ).rejects.toThrow('مكتملة بالفعل');

    expect(completeDeleted).toBe(false);
  });

  test('subscribeAuthSession does not fabricate fake profiles for orphan users and UI clearly surfaces delete-and-reregister', () => {
    const authSource = readFileSync(
      new URL('../src/services/auth.ts', import.meta.url),
      'utf8'
    );
    expect(authSource).toContain('isOrphanAccount: true');
    expect(authSource).not.toContain("username: user.displayName || 'مستخدم'");

    const orphanSession: AuthSessionState = {
      authReady: true,
      user: { uid: 'orphan-uid', displayName: 'علي' } as unknown as AuthSessionState['user'],
      profile: null,
      isOrphanAccount: true,
      profileError: 'بيانات هذا الحساب غير مكتملة.',
    };

    expect(isAuthenticatedSession(orphanSession)).toBe(false);
    expect(isOrphanSession(orphanSession)).toBe(true);

    const gateHtml = renderToStaticMarkup(
      createElement(AuthGatePanel, { authSession: orphanSession })
    );
    expect(gateHtml).toContain('data-incomplete-account-alert="true"');
    expect(gateHtml).toContain('بيانات هذا الحساب غير مكتملة');
    expect(gateHtml).toContain('احذف حسابي غير المكتمل وأعد التسجيل');

    const accountHtml = renderToStaticMarkup(
      createElement(AccountPage, {
        authSession: orphanSession,
        userRooms: [],
        onBackRooms: () => {},
        onCreateRoom: () => {},
        onOpenJoinRequests: () => {},
        onOpenRoom: () => {},
      })
    );
    expect(accountHtml).toContain('بيانات هذا الحساب غير مكتملة');
    expect(accountHtml).toContain('احذف حسابي غير المكتمل وأعد التسجيل');
    expect(accountHtml).not.toContain('غرفي المحفوظة');

    const navbarHtml = renderToStaticMarkup(
      createElement(Navbar, {
        currentPath: '/',
        authSession: orphanSession,
        onNavigate: () => {},
      })
    );
    expect(navbarHtml).toContain('حساب غير مكتمل');
    expect(navbarHtml).not.toContain('حسابي');
  });
});
