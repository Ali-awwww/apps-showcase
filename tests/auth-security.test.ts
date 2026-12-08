import { readFileSync } from 'node:fs';
import {
  loginWithUsername,
  registerAccount,
  usernameToHashId,
  type UserProfileRecord,
} from '../src/services/auth';

describe('Account Registration Atomicity & Login Security (Prompt 11)', () => {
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
    const developerClaim = { exists: false };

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
              developerClaimExists: async () => developerClaim.exists,
              setUsernameClaim: (hashId, data) => {
                writesAttempted++;
                usernamesStore.set(hashId, data);
              },
              setDeveloperClaim: () => {
                writesAttempted++;
                developerClaim.exists = true;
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

  test('registerAccount atomically reserves username and grants developer role strictly inside first transaction', async () => {
    const usernamesStore = new Map<string, Record<string, unknown>>();
    const usersStore = new Map<string, Record<string, unknown>>();
    const developerClaimRef: { current: { uid: string; username: string } | null } = {
      current: null,
    };

    const first = await registerAccount(
      {
        username: 'ali_first',
        displayName: 'علي الأول',
        password: 'password123',
      },
      {
        createAuthUser: async () => ({
          uid: 'uid-ali',
          deleteUser: async () => {},
        }),
        clearLocalCaches: () => {},
        runRegistrationTransaction: async (executor) =>
          executor({
            usernameExists: async (hashId) => usernamesStore.has(hashId),
            developerClaimExists: async () => developerClaimRef.current !== null,
            setUsernameClaim: (hashId, data) => {
              usernamesStore.set(hashId, data);
            },
            setDeveloperClaim: (data) => {
              developerClaimRef.current = { uid: data.uid, username: data.username };
            },
            setUserProfile: (uid, data) => {
              usersStore.set(uid, data);
            },
          }),
      }
    );

    expect(first.isDeveloper).toBe(true);
    expect(developerClaimRef.current?.uid).toBe('uid-ali');
    expect(usersStore.get('uid-ali')?.isDeveloper).toBe(true);

    const second = await registerAccount(
      {
        username: 'second_user',
        displayName: 'الثاني',
        password: 'password123',
      },
      {
        createAuthUser: async () => ({
          uid: 'uid-second',
          deleteUser: async () => {},
        }),
        clearLocalCaches: () => {},
        runRegistrationTransaction: async (executor) =>
          executor({
            usernameExists: async (hashId) => usernamesStore.has(hashId),
            developerClaimExists: async () => developerClaimRef.current !== null,
            setUsernameClaim: (hashId, data) => {
              usernamesStore.set(hashId, data);
            },
            setDeveloperClaim: () => {
              throw new Error('Should not overwrite existing developer claim');
            },
            setUserProfile: (uid, data) => {
              usersStore.set(uid, data);
            },
          }),
      }
    );

    expect(second.isDeveloper).toBe(false);
    expect(usersStore.get('uid-second')?.isDeveloper).toBe(false);
  });

  test('loginWithUsername closes fallback profile creation and signs out when user profile is missing', async () => {
    let signedOut = false;

    await expect(
      loginWithUsername(
        { username: 'orphan_user', password: 'password123' },
        {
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
    expect(authSource).toContain('runTransaction(');
    expect(authSource).not.toContain('fallbackDisplayName');
  });

  test('loginWithUsername succeeds for active profile and rejects suspended profile cleanly', async () => {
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
        signInAuthUser: async () => ({ uid: 'u1' }),
        fetchProfile: async () => activeProfile,
        clearLocalCaches: () => {},
      }
    );
    expect(res.uid).toBe('u1');

    let suspendedSignedOut = false;
    await expect(
      loginWithUsername(
        { username: 'ahmad', password: 'secret' },
        {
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
