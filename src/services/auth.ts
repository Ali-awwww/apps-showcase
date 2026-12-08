import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  type Unsubscribe,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';

export const USERNAME_CONSTRAINTS = {
  minLength: 2,
  maxLength: 32,
  pattern: /^[\p{L}\p{N}_.-]{2,32}$/u,
} as const;

export const DISPLAY_NAME_CONSTRAINTS = {
  minLength: 1,
  maxLength: 60,
} as const;

export const PASSWORD_CONSTRAINTS = {
  minLength: 6,
  maxLength: 128,
} as const;

export type UserRoomRole =
  | 'creator'
  | 'member'
  | 'pending'
  | 'rejected'
  | 'removed';

export interface UserProfileRecord {
  uid: string;
  username: string;
  usernameLower: string;
  displayName: string;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface UserRoomRecord {
  roomId: string;
  roomName: string;
  role: UserRoomRole;
  roomCode: string;
  creatorToken?: string;
  memberId?: string;
  requestId?: string;
  memberName: string;
  rank?: string;
  updatedAt: Date | null;
}

export interface AuthSessionState {
  authReady: boolean;
  user: User | null;
  profile: UserProfileRecord | null;
}

const CREATOR_ROOMS_STORAGE_KEY = 'apps_showcase_creator_rooms_v1';
const VISITOR_SESSIONS_STORAGE_KEY = 'apps_showcase_visitor_sessions_v1';

export function clearRoomLocalStorageCaches(): void {
  try {
    window.localStorage.removeItem(CREATOR_ROOMS_STORAGE_KEY);
    window.localStorage.removeItem(VISITOR_SESSIONS_STORAGE_KEY);
  } catch {
    // Ignore storage unavailability.
  }
}

function toDateOrNull(value: unknown): Date | null {
  if (value instanceof Timestamp) {
    return value.toDate();
  }
  if (value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate();
  }
  return null;
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateUsernameInput(raw: string): {
  valid: boolean;
  username: string;
  usernameLower: string;
  error?: string;
} {
  const username = raw.trim();
  const usernameLower = normalizeUsername(username);
  if (
    username.length < USERNAME_CONSTRAINTS.minLength ||
    username.length > USERNAME_CONSTRAINTS.maxLength
  ) {
    return {
      valid: false,
      username,
      usernameLower,
      error: `المعرف يجب أن يكون بين ${USERNAME_CONSTRAINTS.minLength} و${USERNAME_CONSTRAINTS.maxLength} حرفاً.`,
    };
  }
  if (!USERNAME_CONSTRAINTS.pattern.test(username)) {
    return {
      valid: false,
      username,
      usernameLower,
      error:
        'المعرف يمكن أن يحتوي فقط على حروف (عربية أو إنجليزية) وأرقام والرموز ( _ . - ) دون مسافات.',
    };
  }
  return { valid: true, username, usernameLower };
}

export async function usernameToHashId(usernameLower: string): Promise<string> {
  const bytes = new TextEncoder().encode(usernameLower);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hashToInternalEmail(usernameHashId: string): string {
  return `u_${usernameHashId.slice(0, 40)}@users.apps-showcase.invalid`;
}

export class AuthOperationError extends Error {
  readonly isProviderDisabled: boolean;

  constructor(message: string, isProviderDisabled = false) {
    super(message);
    this.name = 'AuthOperationError';
    this.isProviderDisabled = isProviderDisabled;
  }
}

export function mapFirebaseAuthError(error: unknown): {
  message: string;
  isProviderDisabled: boolean;
} {
  const code =
    typeof (error as { code?: unknown })?.code === 'string'
      ? (error as { code: string }).code
      : '';

  switch (code) {
    case 'auth/email-already-in-use':
      return {
        message: 'هذا المعرف مستخدم بالفعل، يرجى اختيار معرف آخر.',
        isProviderDisabled: false,
      };
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return {
        message: 'المعرف أو كلمة السر غير صحيحة.',
        isProviderDisabled: false,
      };
    case 'auth/weak-password':
      return {
        message: `كلمة السر قصيرة جداً؛ يجب أن تكون ${PASSWORD_CONSTRAINTS.minLength} أحرف على الأقل.`,
        isProviderDisabled: false,
      };
    case 'auth/too-many-requests':
      return {
        message: 'محاولات دخول متكررة، يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.',
        isProviderDisabled: false,
      };
    case 'auth/network-request-failed':
      return {
        message: 'تعذر الاتصال بالخادم، تحقق من اتصال الإنترنت.',
        isProviderDisabled: false,
      };
    case 'auth/operation-not-allowed':
    case 'auth/configuration-not-found':
      return {
        message:
          'مزوّد تسجيل الدخول بكلمة المرور غير مفعّل في Firebase Console حالياً (Authentication → Sign-in method → Email/Password).',
        isProviderDisabled: true,
      };
    default:
      if (error instanceof AuthOperationError) {
        return {
          message: error.message,
          isProviderDisabled: error.isProviderDisabled,
        };
      }
      if (error instanceof Error && error.message) {
        return { message: error.message, isProviderDisabled: false };
      }
      return {
        message: 'تعذر إتمام العملية حالياً. يرجى المحاولة مرة أخرى.',
        isProviderDisabled: false,
      };
  }
}

export async function checkUsernameAvailable(username: string): Promise<boolean> {
  const validated = validateUsernameInput(username);
  if (!validated.valid) {
    throw new AuthOperationError(validated.error ?? 'المعرف غير صالح.');
  }
  const hashId = await usernameToHashId(validated.usernameLower);
  const path = `usernames/${hashId}`;
  try {
    const snap = await getDoc(doc(db, 'usernames', hashId));
    return !snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchUserProfile(
  uid: string
): Promise<UserProfileRecord | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      uid: typeof data.uid === 'string' ? data.uid : uid,
      username: typeof data.username === 'string' ? data.username : '',
      usernameLower:
        typeof data.usernameLower === 'string' ? data.usernameLower : '',
      displayName: typeof data.displayName === 'string' ? data.displayName : '',
      createdAt: toDateOrNull(data.createdAt),
      updatedAt: toDateOrNull(data.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function registerAccount(input: {
  username: string;
  displayName: string;
  password: string;
}): Promise<UserProfileRecord> {
  const validated = validateUsernameInput(input.username);
  if (!validated.valid) {
    throw new AuthOperationError(validated.error ?? 'المعرف غير صالح.');
  }

  const displayName = input.displayName.trim();
  if (
    displayName.length < DISPLAY_NAME_CONSTRAINTS.minLength ||
    displayName.length > DISPLAY_NAME_CONSTRAINTS.maxLength
  ) {
    throw new AuthOperationError(
      `اسم العرض يجب أن يكون بين ${DISPLAY_NAME_CONSTRAINTS.minLength} و${DISPLAY_NAME_CONSTRAINTS.maxLength} حرفاً.`
    );
  }

  const password = input.password;
  if (
    password.length < PASSWORD_CONSTRAINTS.minLength ||
    password.length > PASSWORD_CONSTRAINTS.maxLength
  ) {
    throw new AuthOperationError(
      `كلمة السر يجب أن تكون بين ${PASSWORD_CONSTRAINTS.minLength} و${PASSWORD_CONSTRAINTS.maxLength} حرفاً.`
    );
  }

  const hashId = await usernameToHashId(validated.usernameLower);
  const internalEmail = hashToInternalEmail(hashId);

  const available = await checkUsernameAvailable(validated.username);
  if (!available) {
    throw new AuthOperationError(
      'هذا المعرف مستخدم بالفعل، يرجى اختيار معرف آخر.'
    );
  }

  let createdUser: User | null = null;
  try {
    const cred = await createUserWithEmailAndPassword(
      auth,
      internalEmail,
      password
    );
    createdUser = cred.user;
  } catch (err) {
    const mapped = mapFirebaseAuthError(err);
    throw new AuthOperationError(mapped.message, mapped.isProviderDisabled);
  }

  try {
    await updateProfile(createdUser, { displayName });
  } catch {
    // Non-fatal; Firestore profile is authoritative for displayName.
  }

  try {
    clearRoomLocalStorageCaches();
    const batch = writeBatch(db);
    const ts = serverTimestamp();

    batch.set(doc(db, 'usernames', hashId), {
      uid: createdUser.uid,
      username: validated.username,
      createdAt: ts,
    });

    batch.set(doc(db, 'users', createdUser.uid), {
      uid: createdUser.uid,
      username: validated.username,
      usernameLower: validated.usernameLower,
      displayName,
      createdAt: ts,
      updatedAt: ts,
    });

    await batch.commit();

    return {
      uid: createdUser.uid,
      username: validated.username,
      usernameLower: validated.usernameLower,
      displayName,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  } catch (error) {
    // Roll back orphan auth user if username reservation collided.
    try {
      await createdUser.delete();
    } catch {
      // Ignore rollback failure.
    }
    throw new AuthOperationError(
      'تعذر إتمام إنشاء الحساب أو أن المعرف مستخدم بالفعل.'
    );
  }
}

export async function loginWithUsername(input: {
  username: string;
  password: string;
}): Promise<UserProfileRecord> {
  const validated = validateUsernameInput(input.username);
  if (!validated.valid) {
    throw new AuthOperationError(validated.error ?? 'المعرف غير صالح.');
  }
  if (!input.password) {
    throw new AuthOperationError('يرجى إدخال كلمة السر.');
  }

  const hashId = await usernameToHashId(validated.usernameLower);
  const internalEmail = hashToInternalEmail(hashId);

  let signedInUser: User;
  try {
    const cred = await signInWithEmailAndPassword(
      auth,
      internalEmail,
      input.password
    );
    signedInUser = cred.user;
  } catch (err) {
    const mapped = mapFirebaseAuthError(err);
    throw new AuthOperationError(mapped.message, mapped.isProviderDisabled);
  }

  clearRoomLocalStorageCaches();

  const existingProfile = await fetchUserProfile(signedInUser.uid);
  if (existingProfile) {
    return existingProfile;
  }

  const fallbackDisplayName =
    signedInUser.displayName?.trim() || validated.username;
  const ts = serverTimestamp();
  await setDoc(doc(db, 'users', signedInUser.uid), {
    uid: signedInUser.uid,
    username: validated.username,
    usernameLower: validated.usernameLower,
    displayName: fallbackDisplayName,
    createdAt: ts,
    updatedAt: ts,
  });

  return {
    uid: signedInUser.uid,
    username: validated.username,
    usernameLower: validated.usernameLower,
    displayName: fallbackDisplayName,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

export async function logoutAccount(): Promise<void> {
  clearRoomLocalStorageCaches();
  await signOut(auth);
}

export function subscribeAuthSession(
  callback: (session: AuthSessionState) => void
): Unsubscribe {
  let profileUnsub: Unsubscribe | null = null;

  const authUnsub = onAuthStateChanged(auth, (user) => {
    if (profileUnsub) {
      profileUnsub();
      profileUnsub = null;
    }

    if (!user) {
      callback({ authReady: true, user: null, profile: null });
      return;
    }

    const ref = doc(db, 'users', user.uid);
    profileUnsub = onSnapshot(
      ref,
      (snap) => {
        if (!snap.exists()) {
          callback({
            authReady: true,
            user,
            profile: {
              uid: user.uid,
              username: user.displayName || 'مستخدم',
              usernameLower: (user.displayName || 'user').toLowerCase(),
              displayName: user.displayName || 'مستخدم',
              createdAt: null,
              updatedAt: null,
            },
          });
          return;
        }
        const data = snap.data();
        callback({
          authReady: true,
          user,
          profile: {
            uid: typeof data.uid === 'string' ? data.uid : user.uid,
            username: typeof data.username === 'string' ? data.username : '',
            usernameLower:
              typeof data.usernameLower === 'string' ? data.usernameLower : '',
            displayName:
              typeof data.displayName === 'string'
                ? data.displayName
                : user.displayName || '',
            createdAt: toDateOrNull(data.createdAt),
            updatedAt: toDateOrNull(data.updatedAt),
          },
        });
      },
      () => {
        callback({
          authReady: true,
          user,
          profile: {
            uid: user.uid,
            username: user.displayName || '',
            usernameLower: '',
            displayName: user.displayName || 'مستخدم',
            createdAt: null,
            updatedAt: null,
          },
        });
      }
    );
  });

  return () => {
    if (profileUnsub) profileUnsub();
    authUnsub();
  };
}

export async function upsertUserRoomEntry(
  uid: string,
  entry: Omit<UserRoomRecord, 'updatedAt'>
): Promise<void> {
  const path = `users/${uid}/rooms/${entry.roomId}`;
  try {
    const payload: Record<string, unknown> = {
      roomId: entry.roomId,
      roomName: entry.roomName,
      role: entry.role,
      roomCode: entry.roomCode,
      memberName: entry.memberName,
      updatedAt: serverTimestamp(),
    };
    if (entry.creatorToken) payload.creatorToken = entry.creatorToken;
    if (entry.memberId) payload.memberId = entry.memberId;
    if (entry.requestId) payload.requestId = entry.requestId;
    if (entry.rank) payload.rank = entry.rank;

    await setDoc(doc(db, 'users', uid, 'rooms', entry.roomId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeUserRooms(
  uid: string,
  onRooms: (rooms: UserRoomRecord[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const path = `users/${uid}/rooms`;
  const ref = collection(db, 'users', uid, 'rooms');

  return onSnapshot(
    ref,
    (snapshot) => {
      const list: UserRoomRecord[] = snapshot.docs
        .map((d) => {
          const data = d.data();
          const roleRaw = data.role;
          const role: UserRoomRole =
            roleRaw === 'creator' ||
            roleRaw === 'member' ||
            roleRaw === 'pending' ||
            roleRaw === 'rejected' ||
            roleRaw === 'removed'
              ? roleRaw
              : 'member';
          return {
            roomId: typeof data.roomId === 'string' ? data.roomId : d.id,
            roomName: typeof data.roomName === 'string' ? data.roomName : '',
            role,
            roomCode: typeof data.roomCode === 'string' ? data.roomCode : '',
            creatorToken:
              typeof data.creatorToken === 'string'
                ? data.creatorToken
                : undefined,
            memberId:
              typeof data.memberId === 'string' ? data.memberId : undefined,
            requestId:
              typeof data.requestId === 'string' ? data.requestId : undefined,
            memberName:
              typeof data.memberName === 'string' ? data.memberName : '',
            rank: typeof data.rank === 'string' ? data.rank : undefined,
            updatedAt: toDateOrNull(data.updatedAt),
          };
        })
        .sort((a, b) => {
          const ta = a.updatedAt ? a.updatedAt.getTime() : Number.MAX_SAFE_INTEGER;
          const tb = b.updatedAt ? b.updatedAt.getTime() : Number.MAX_SAFE_INTEGER;
          return tb - ta;
        });
      onRooms(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
          return;
        }
        throw wrapped;
      }
    }
  );
}
