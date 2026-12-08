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
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import {
  normalizeAvatarIdentity,
  validateAvatarFile,
  type AvatarType,
  type PresetAvatarIconId,
} from '../lib/avatars';
import {
  uploadAvatarToSupabase,
  type UploadAvatarStorageDeps,
} from '../lib/media';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';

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

export type UserAccountStatus = 'active' | 'suspended';

export interface UserProfileRecord {
  uid: string;
  username: string;
  usernameLower: string;
  displayName: string;
  isDeveloper: boolean;
  status: UserAccountStatus;
  avatarType?: AvatarType;
  avatarIcon?: PresetAvatarIconId;
  avatarUrl?: string;
  roomProfileCompleted?: boolean;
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
  isOrphanAccount?: boolean;
  profileError?: string | null;
}

export function isAuthenticatedSession(
  session?: AuthSessionState | null
): boolean {
  return Boolean(
    session?.authReady &&
      session.user &&
      session.profile &&
      !session.isOrphanAccount
  );
}

export function isOrphanSession(
  session?: AuthSessionState | null
): boolean {
  return Boolean(
    session?.authReady &&
      session.user &&
      (session.isOrphanAccount === true || !session.profile)
  );
}

export function isDeveloperSession(
  session?: AuthSessionState | null
): boolean {
  return Boolean(
    session?.authReady &&
      session.user &&
      !session.isOrphanAccount &&
      session.profile?.isDeveloper === true &&
      session.profile?.status !== 'suspended'
  );
}

export function isSuspendedSession(
  session?: AuthSessionState | null
): boolean {
  return Boolean(
    session?.authReady &&
      session.user &&
      session.profile?.status === 'suspended'
  );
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

export interface AuthOperationErrorOptions {
  code?: string;
  rawMessage?: string;
  detail?: string;
}

export class AuthOperationError extends Error {
  readonly isProviderDisabled: boolean;
  readonly isIncompleteAccount: boolean;
  readonly code?: string;
  readonly rawMessage?: string;
  readonly detail?: string;

  constructor(
    message: string,
    isProviderDisabled = false,
    isIncompleteAccount = false,
    options?: AuthOperationErrorOptions
  ) {
    super(message);
    this.name = 'AuthOperationError';
    this.isProviderDisabled = isProviderDisabled;
    this.isIncompleteAccount = isIncompleteAccount;
    this.code = options?.code;
    this.rawMessage = options?.rawMessage;
    this.detail = options?.detail;
  }
}

// Plain message for auth/network-request-failed. Byte-identical everywhere
// it appears: mapFirebaseAuthError and the probe fallback share this const
// so the two can never drift apart.
export const NETWORK_ERROR_PLAIN_MESSAGE =
  'تعذر الاتصال بالخادم، تحقق من اتصال الإنترنت.';

export function mapFirebaseAuthError(error: unknown): {
  message: string;
  isProviderDisabled: boolean;
  code: string;
  rawMessage: string;
} {
  const code =
    typeof (error as { code?: unknown })?.code === 'string'
      ? (error as { code: string }).code
      : '';
  const rawMessage =
    typeof (error as { message?: unknown })?.message === 'string'
      ? (error as { message: string }).message
      : '';

  let message: string;
  let isProviderDisabled = false;

  switch (code) {
    case 'auth/email-already-in-use':
      message = 'هذا المعرف مستخدم بالفعل، يرجى اختيار معرف آخر.';
      break;
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      message = 'المعرف أو كلمة السر غير صحيحة.';
      break;
    case 'auth/weak-password':
      message = `كلمة السر قصيرة جداً؛ يجب أن تكون ${PASSWORD_CONSTRAINTS.minLength} أحرف على الأقل.`;
      break;
    case 'auth/too-many-requests':
      message = 'محاولات دخول متكررة، يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.';
      break;
    case 'auth/network-request-failed':
      message = NETWORK_ERROR_PLAIN_MESSAGE;
      break;
    case 'auth/operation-not-allowed':
    case 'auth/configuration-not-found':
      message =
        'مزوّد تسجيل الدخول بكلمة المرور غير مفعّل في Firebase Console حالياً (Authentication → Sign-in method → Email/Password).';
      isProviderDisabled = true;
      break;
    default:
      if (error instanceof AuthOperationError) {
        return {
          message: error.message,
          isProviderDisabled: error.isProviderDisabled,
          code: error.code ?? code,
          rawMessage: error.rawMessage ?? rawMessage,
        };
      }
      if (error instanceof Error && error.message) {
        return { message: error.message, isProviderDisabled: false, code, rawMessage };
      }
      message = 'تعذر إتمام العملية حالياً. يرجى المحاولة مرة أخرى.';
      break;
  }

  return { message, isProviderDisabled, code, rawMessage };
}

// ---------------------------------------------------------------------------
// Connectivity probe (SPEC-AUTH-ERROR-TRUTH §2): on
// auth/network-request-failed only, find out WHICH leg failed so the UI can
// show the real reason in plain Arabic instead of one generic line.
// Keyless by construction: no apiKey, no query params, no request body.
// The probe never throws and never runs longer than its total budget.
// ---------------------------------------------------------------------------

export const AUTH_CONNECTIVITY_PROBE_URL =
  'https://identitytoolkit.googleapis.com/';
export const AUTH_CONNECTIVITY_PROBE_TIMEOUT_MS = 3000;
export const AUTH_CONNECTIVITY_PROBE_TOTAL_BUDGET_MS = 4000;

export interface ConnectivityProbeResult {
  internet: boolean;
  authServer: boolean;
  firestore: boolean;
}

export interface ProbeAuthConnectivityDeps {
  fetchOwnOrigin?: () => Promise<unknown>;
  fetchAuthServer?: () => Promise<unknown>;
  fetchFirestoreDoc?: () => Promise<unknown>;
  timeoutMs?: number;
  totalBudgetMs?: number;
}

async function probeLegOk(
  run: () => Promise<unknown>,
  timeoutMs: number
): Promise<boolean> {
  try {
    return await Promise.race([
      run().then(
        () => true,
        () => false
      ),
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } catch {
    return false;
  }
}

async function defaultFetchOwnOrigin(): Promise<unknown> {
  if (typeof window === 'undefined' || !window.location?.origin) {
    throw new Error('no window origin');
  }
  return fetch(window.location.origin, { method: 'HEAD' });
}

async function defaultFetchAuthServer(): Promise<unknown> {
  // Plain GET to the root: any HTTP status proves TCP+TLS+HTTP
  // reachability. NO apiKey, NO query params, NO request body.
  return fetch(AUTH_CONNECTIVITY_PROBE_URL, { method: 'GET' });
}

/**
 * A Firestore rejection proves the server responded when it carries a
 * server-side code. firestore.rules default-denies every read of
 * test/connection, so 'permission-denied' (and 'unauthenticated') can
 * only come from a Firestore server that received, evaluated and
 * answered the request. Anything else (network-style failures such as
 * 'unavailable', timeouts, fetch failures) still means unreachable.
 */
export function isFirestoreReachableRejection(error: unknown): boolean {
  const code =
    typeof (error as { code?: unknown })?.code === 'string'
      ? (error as { code: string }).code
      : '';
  return code === 'permission-denied' || code === 'unauthenticated';
}

async function defaultFetchFirestoreDoc(): Promise<unknown> {
  // Cheap getDoc on a public doc, same pattern as testConnection() in
  // src/lib/firebase.ts (doc test/connection).
  try {
    return await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (err) {
    // Firestore rules deny every read of test/connection, so a rules
    // denial still proves the database server responded. Only
    // network-style failures rethrow (and read as unreachable).
    if (isFirestoreReachableRejection(err)) {
      return undefined;
    }
    throw err;
  }
}

export async function probeAuthConnectivity(
  deps?: ProbeAuthConnectivityDeps
): Promise<ConnectivityProbeResult> {
  const timeoutMs = deps?.timeoutMs ?? AUTH_CONNECTIVITY_PROBE_TIMEOUT_MS;
  const totalBudgetMs =
    deps?.totalBudgetMs ?? AUTH_CONNECTIVITY_PROBE_TOTAL_BUDGET_MS;
  const result: ConnectivityProbeResult = {
    internet: false,
    authServer: false,
    firestore: false,
  };
  try {
    const legs = Promise.all([
      probeLegOk(
        deps?.fetchOwnOrigin ?? defaultFetchOwnOrigin,
        timeoutMs
      ).then((value) => {
        result.internet = value;
      }),
      probeLegOk(
        deps?.fetchAuthServer ?? defaultFetchAuthServer,
        timeoutMs
      ).then((value) => {
        result.authServer = value;
      }),
      probeLegOk(
        deps?.fetchFirestoreDoc ?? defaultFetchFirestoreDoc,
        timeoutMs
      ).then((value) => {
        result.firestore = value;
      }),
    ]);
    await Promise.race([
      legs,
      new Promise<void>((resolve) => {
        setTimeout(resolve, totalBudgetMs);
      }),
    ]);
  } catch {
    // The probe never throws: partial results are still useful.
  }
  return result;
}

export function describeConnectivityProbe(
  result: ConnectivityProbeResult,
  fallbackMessage: string = NETWORK_ERROR_PLAIN_MESSAGE
): string {
  if (!result.internet && !result.authServer) {
    return 'لا يوجد اتصال بالإنترنت من جهازك.';
  }
  if (result.internet && !result.authServer) {
    return 'الإنترنت يعمل، لكن خادم تسجيل الدخول لا يرد من جهازك (قد يحجبه VPN أو الشبكة).';
  }
  if (result.internet && result.authServer && !result.firestore) {
    return 'خادم تسجيل الدخول يرد، لكن قاعدة البيانات لا ترد من جهازك.';
  }
  // All true, or internet false while the auth server still answers
  // (captive/weird routing): no specific leg to blame — fall back to the
  // plain mapped message, never invent a cause the probe did not measure.
  return fallbackMessage;
}

function mappedAuthError(error: unknown): AuthOperationError {
  const mapped = mapFirebaseAuthError(error);
  return new AuthOperationError(mapped.message, mapped.isProviderDisabled, false, {
    code: mapped.code || undefined,
    rawMessage: mapped.rawMessage || undefined,
  });
}

async function toAuthOperationError(
  error: unknown,
  probeDeps?: ProbeAuthConnectivityDeps
): Promise<AuthOperationError> {
  const mapped = mapFirebaseAuthError(error);
  let detail: string | undefined;
  if (mapped.code === 'auth/network-request-failed') {
    const probe = await probeAuthConnectivity(probeDeps);
    const described = describeConnectivityProbe(probe, mapped.message);
    // Attach the probe line only when it says something more specific
    // than the plain message; never show the same line twice in the UI.
    if (described !== mapped.message) detail = described;
  }
  return new AuthOperationError(mapped.message, mapped.isProviderDisabled, false, {
    code: mapped.code || undefined,
    rawMessage: mapped.rawMessage || undefined,
    ...(detail ? { detail } : {}),
  });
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

function mapUserProfileDoc(
  uid: string,
  data: Record<string, unknown>
): UserProfileRecord {
  const hasAvatarFields =
    data.avatarType !== undefined ||
    data.avatarIcon !== undefined ||
    data.avatarUrl !== undefined;
  const normalizedAvatar = hasAvatarFields
    ? normalizeAvatarIdentity({
        avatarType: data.avatarType,
        avatarIcon: data.avatarIcon,
        avatarUrl: data.avatarUrl,
      })
    : null;

  return {
    uid: typeof data.uid === 'string' ? data.uid : uid,
    username: typeof data.username === 'string' ? data.username : '',
    usernameLower:
      typeof data.usernameLower === 'string' ? data.usernameLower : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : '',
    isDeveloper: data.isDeveloper === true,
    status: data.status === 'suspended' ? 'suspended' : 'active',
    ...(normalizedAvatar
      ? {
          avatarType: normalizedAvatar.avatarType,
          avatarIcon: normalizedAvatar.avatarIcon,
          ...(normalizedAvatar.avatarUrl
            ? { avatarUrl: normalizedAvatar.avatarUrl }
            : {}),
        }
      : {}),
    roomProfileCompleted: data.roomProfileCompleted === true,
    createdAt: toDateOrNull(data.createdAt),
    updatedAt: toDateOrNull(data.updatedAt),
  };
}

export type UploadAvatarDeps = UploadAvatarStorageDeps;

export async function uploadUserAvatarFile(
  uid: string,
  file: File,
  deps?: UploadAvatarDeps
): Promise<string> {
  const validation = validateAvatarFile(file);
  if (!validation.valid) {
    throw new AuthOperationError(validation.error ?? 'ملف الصورة غير صالح.');
  }

  try {
    return await uploadAvatarToSupabase(uid, file, deps);
  } catch (err) {
    if (err instanceof AuthOperationError) throw err;
    if (err instanceof Error && err.message) {
      throw new AuthOperationError(err.message);
    }
    throw new AuthOperationError(
      'تعذر رفع الصورة حالياً. يمكنك اختيار أيقونة بدلاً منها أو المحاولة مجدداً.'
    );
  }
}

export interface SaveRoomIdentityInput {
  displayName: string;
  avatarType: AvatarType;
  avatarIcon?: PresetAvatarIconId;
  avatarUrl?: string;
}

export interface SaveRoomIdentityDeps {
  updateUserDoc?: (
    uid: string,
    patch: Record<string, unknown>
  ) => Promise<void>;
  updateAuthProfile?: (displayName: string) => Promise<void>;
}

export async function saveUserRoomIdentity(
  uid: string,
  input: SaveRoomIdentityInput,
  deps?: SaveRoomIdentityDeps
): Promise<{
  displayName: string;
  avatarType: AvatarType;
  avatarIcon: PresetAvatarIconId;
  avatarUrl?: string;
  roomProfileCompleted: true;
}> {
  const displayName = input.displayName.trim();
  if (
    displayName.length < DISPLAY_NAME_CONSTRAINTS.minLength ||
    displayName.length > DISPLAY_NAME_CONSTRAINTS.maxLength
  ) {
    throw new AuthOperationError(
      `الاسم يجب أن يكون بين ${DISPLAY_NAME_CONSTRAINTS.minLength} و${DISPLAY_NAME_CONSTRAINTS.maxLength} حرفاً.`
    );
  }

  const normalized = normalizeAvatarIdentity({
    avatarType: input.avatarType,
    avatarIcon: input.avatarIcon,
    avatarUrl: input.avatarUrl,
  });

  if (normalized.avatarType === 'image' && !normalized.avatarUrl) {
    throw new AuthOperationError('يرجى رفع صورة صالحة أو اختيار أيقونة.');
  }

  const patch: Record<string, unknown> = {
    displayName,
    avatarType: normalized.avatarType,
    avatarIcon: normalized.avatarIcon,
    roomProfileCompleted: true,
    updatedAt: deps?.updateUserDoc ? new Date() : serverTimestamp(),
  };

  if (normalized.avatarType === 'image' && normalized.avatarUrl) {
    patch.avatarUrl = normalized.avatarUrl;
  } else if (!deps?.updateUserDoc) {
    patch.avatarUrl = deleteField();
  }

  const path = `users/${uid}`;
  try {
    if (deps?.updateUserDoc) {
      await deps.updateUserDoc(uid, patch);
    } else {
      await updateDoc(doc(db, 'users', uid), patch);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  if (deps?.updateAuthProfile) {
    try {
      await deps.updateAuthProfile(displayName);
    } catch {
      // Non-fatal
    }
  } else if (auth.currentUser?.uid === uid) {
    try {
      await updateProfile(auth.currentUser, { displayName });
    } catch {
      // Non-fatal
    }
  }

  return {
    displayName,
    avatarType: normalized.avatarType,
    avatarIcon: normalized.avatarIcon,
    ...(normalized.avatarUrl ? { avatarUrl: normalized.avatarUrl } : {}),
    roomProfileCompleted: true,
  };
}

export async function fetchUserProfile(
  uid: string
): Promise<UserProfileRecord | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    return mapUserProfileDoc(uid, snap.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export interface RegisterAccountTxContext {
  usernameExists: (hashId: string) => Promise<boolean>;
  setUsernameClaim: (
    hashId: string,
    data: { uid: string; username: string; createdAt: unknown }
  ) => void;
  setUserProfile: (
    uid: string,
    data: {
      uid: string;
      username: string;
      usernameLower: string;
      displayName: string;
      isDeveloper: false;
      status: UserAccountStatus;
      createdAt: unknown;
      updatedAt: unknown;
    }
  ) => void;
}

export interface RegisterAccountDeps {
  createAuthUser?: (
    internalEmail: string,
    password: string,
    displayName: string
  ) => Promise<{ uid: string; deleteUser: () => Promise<void> }>;
  runRegistrationTransaction?: <T>(
    executor: (ctx: RegisterAccountTxContext) => Promise<T>
  ) => Promise<T>;
  clearLocalCaches?: () => void;
  probeDeps?: ProbeAuthConnectivityDeps;
}

export async function registerAccount(
  input: {
    username: string;
    displayName: string;
    password: string;
  },
  deps?: RegisterAccountDeps
): Promise<UserProfileRecord> {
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

  let createdUid = '';
  let deleteCreatedUser: () => Promise<void> = async () => {};

  if (deps?.createAuthUser) {
    try {
      const created = await deps.createAuthUser(
        internalEmail,
        password,
        displayName
      );
      createdUid = created.uid;
      deleteCreatedUser = created.deleteUser;
    } catch (err) {
      throw await toAuthOperationError(err, deps?.probeDeps);
    }
  } else {
    let createdUser: User;
    try {
      const cred = await createUserWithEmailAndPassword(
        auth,
        internalEmail,
        password
      );
      createdUser = cred.user;
    } catch (err) {
      throw await toAuthOperationError(err, deps?.probeDeps);
    }

    try {
      await updateProfile(createdUser, { displayName });
    } catch {
      // Non-fatal; Firestore profile is authoritative for displayName.
    }

    createdUid = createdUser.uid;
    deleteCreatedUser = async () => {
      await createdUser.delete();
    };
  }

  const executeTransaction: <T>(
    fn: (ctx: RegisterAccountTxContext) => Promise<T>
  ) => Promise<T> = deps?.runRegistrationTransaction
    ? deps.runRegistrationTransaction
    : async (fn) =>
        runTransaction(db, async (tx) => {
          const ctx: RegisterAccountTxContext = {
            usernameExists: async (id) => {
              const snap = await tx.get(doc(db, 'usernames', id));
              return snap.exists();
            },
            setUsernameClaim: (id, data) => {
              tx.set(doc(db, 'usernames', id), data);
            },
            setUserProfile: (uid, data) => {
              tx.set(doc(db, 'users', uid), data);
            },
          };
          return fn(ctx);
        });

  try {
    if (deps?.clearLocalCaches) {
      deps.clearLocalCaches();
    } else {
      clearRoomLocalStorageCaches();
    }

    await executeTransaction(async (ctx) => {
      // Always perform all reads inside the transaction before any writes.
      const usernameTaken = await ctx.usernameExists(hashId);
      if (usernameTaken) {
        throw new AuthOperationError(
          'هذا المعرف مستخدم بالفعل، يرجى اختيار معرف آخر.'
        );
      }

      const ts = deps?.runRegistrationTransaction ? new Date() : serverTimestamp();

      ctx.setUsernameClaim(hashId, {
        uid: createdUid,
        username: validated.username,
        createdAt: ts,
      });

      ctx.setUserProfile(createdUid, {
        uid: createdUid,
        username: validated.username,
        usernameLower: validated.usernameLower,
        displayName,
        isDeveloper: false,
        status: 'active',
        createdAt: ts,
        updatedAt: ts,
      });
    });

    return {
      uid: createdUid,
      username: validated.username,
      usernameLower: validated.usernameLower,
      displayName,
      isDeveloper: false,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  } catch (err) {
    // Roll back orphan auth user if atomic reservation failed or collided.
    try {
      await deleteCreatedUser();
    } catch {
      // Ignore rollback failure.
    }
    if (err instanceof AuthOperationError) {
      throw err;
    }
    throw new AuthOperationError(
      'تعذر إتمام إنشاء الحساب أو أن المعرف مستخدم بالفعل.'
    );
  }
}

export interface RepairOrphanTxContext {
  getUsernameClaim: (
    hashId: string
  ) => Promise<{ uid: string; username?: string } | null>;
  getUserProfile: (uid: string) => Promise<UserProfileRecord | null>;
  setUsernameClaim: (
    hashId: string,
    data: { uid: string; username: string; createdAt: unknown }
  ) => void;
  setUserProfile: (
    uid: string,
    data: {
      uid: string;
      username: string;
      usernameLower: string;
      displayName: string;
      isDeveloper: false;
      status: UserAccountStatus;
      createdAt: unknown;
      updatedAt: unknown;
    }
  ) => void;
}

export interface LoginAccountDeps {
  signInAuthUser?: (
    internalEmail: string,
    password: string
  ) => Promise<{ uid: string; displayName?: string | null }>;
  fetchProfile?: (uid: string) => Promise<UserProfileRecord | null>;
  runRepairTransaction?: <T>(
    executor: (ctx: RepairOrphanTxContext) => Promise<T>
  ) => Promise<T>;
  updateAuthProfile?: (displayName: string) => Promise<void>;
  signOutUser?: () => Promise<void>;
  clearLocalCaches?: () => void;
  probeDeps?: ProbeAuthConnectivityDeps;
}

export async function loginWithUsername(
  input: {
    username: string;
    password: string;
  },
  deps?: LoginAccountDeps
): Promise<UserProfileRecord> {
  const validated = validateUsernameInput(input.username);
  if (!validated.valid) {
    throw new AuthOperationError(validated.error ?? 'المعرف غير صالح.');
  }
  if (!input.password) {
    throw new AuthOperationError('يرجى إدخال كلمة السر.');
  }

  const hashId = await usernameToHashId(validated.usernameLower);
  const internalEmail = hashToInternalEmail(hashId);

  let signedInUid: string;
  let authDisplayName: string | null | undefined = null;
  try {
    if (deps?.signInAuthUser) {
      const res = await deps.signInAuthUser(internalEmail, input.password);
      signedInUid = res.uid;
      authDisplayName = res.displayName;
    } else {
      const cred = await signInWithEmailAndPassword(
        auth,
        internalEmail,
        input.password
      );
      signedInUid = cred.user.uid;
      authDisplayName = cred.user.displayName;
    }
  } catch (err) {
    throw await toAuthOperationError(err, deps?.probeDeps);
  }

  const clearCaches = deps?.clearLocalCaches ?? clearRoomLocalStorageCaches;
  const performSignOut =
    deps?.signOutUser ??
    (async () => {
      await signOut(auth);
    });

  clearCaches();

  let existingProfile: UserProfileRecord | null = null;
  try {
    existingProfile = deps?.fetchProfile
      ? await deps.fetchProfile(signedInUid)
      : await fetchUserProfile(signedInUid);
  } catch {
    try {
      await performSignOut();
    } catch {
      // Ignore signOut fallback errors.
    }
    clearCaches();
    throw new AuthOperationError(
      'بيانات هذا الحساب غير مكتملة أو تعذّر الوصول إلى قاعدة البيانات. تأكد من نشر قواعد Firestore أو احذف الحساب غير المكتمل وأعد التسجيل.',
      false,
      true
    );
  }

  if (existingProfile) {
    if (existingProfile.status === 'suspended') {
      try {
        await performSignOut();
      } catch {
        // Ignore signOut fallback errors.
      }
      clearCaches();
      throw new AuthOperationError(
        'تم إيقاف هذا الحساب من قِبل المطور ولا يمكن الدخول إليه حالياً.'
      );
    }
    return existingProfile;
  }

  // Orphan Auth account (users/{uid} missing, typically created when Firestore
  // rules blocked profile creation): atomically recreate username claim + profile
  // instead of kicking the user out.
  const canRunRealTransaction =
    !deps?.signInAuthUser && !deps?.fetchProfile;

  const executeRepairTransaction: (<T>(
    fn: (ctx: RepairOrphanTxContext) => Promise<T>
  ) => Promise<T>) | null = deps?.runRepairTransaction
    ? deps.runRepairTransaction
    : canRunRealTransaction
      ? async (fn) =>
          runTransaction(db, async (tx) => {
            const ctx: RepairOrphanTxContext = {
              getUsernameClaim: async (id) => {
                const snap = await tx.get(doc(db, 'usernames', id));
                if (!snap.exists()) return null;
                const d = snap.data() as Record<string, unknown>;
                return {
                  uid: typeof d.uid === 'string' ? d.uid : '',
                  username:
                    typeof d.username === 'string' ? d.username : undefined,
                };
              },
              getUserProfile: async (uid) => {
                const snap = await tx.get(doc(db, 'users', uid));
                if (!snap.exists()) return null;
                return mapUserProfileDoc(
                  uid,
                  snap.data() as Record<string, unknown>
                );
              },
              setUsernameClaim: (id, data) => {
                tx.set(doc(db, 'usernames', id), data);
              },
              setUserProfile: (uid, data) => {
                tx.set(doc(db, 'users', uid), data);
              },
            };
            return fn(ctx);
          })
      : null;

  if (!executeRepairTransaction) {
    try {
      await performSignOut();
    } catch {
      // Ignore signOut fallback errors.
    }
    clearCaches();
    throw new AuthOperationError(
      'بيانات هذا الحساب غير مكتملة أو لم يتم حجز المعرف الخاص به. يمكنك حذف الحساب غير المكتمل وإعادة التسجيل.',
      false,
      true
    );
  }

  try {
    const repairedProfile = await executeRepairTransaction(async (ctx) => {
      const usernameClaim = await ctx.getUsernameClaim(hashId);
      if (usernameClaim && usernameClaim.uid !== signedInUid) {
        throw new AuthOperationError(
          'بيانات هذا الحساب غير مكتملة لأن المعرف محجوز لحساب آخر.',
          false,
          true
        );
      }

      const existingInTx = await ctx.getUserProfile(signedInUid);
      if (existingInTx) {
        return existingInTx;
      }

      const ts = deps?.runRepairTransaction ? new Date() : serverTimestamp();
      const resolvedDisplayName =
        (authDisplayName ?? '')
          .trim()
          .slice(0, DISPLAY_NAME_CONSTRAINTS.maxLength) || validated.username;

      if (!usernameClaim) {
        ctx.setUsernameClaim(hashId, {
          uid: signedInUid,
          username: validated.username,
          createdAt: ts,
        });
      }

      ctx.setUserProfile(signedInUid, {
        uid: signedInUid,
        username: validated.username,
        usernameLower: validated.usernameLower,
        displayName: resolvedDisplayName,
        isDeveloper: false,
        status: 'active',
        createdAt: ts,
        updatedAt: ts,
      });

      return {
        uid: signedInUid,
        username: validated.username,
        usernameLower: validated.usernameLower,
        displayName: resolvedDisplayName,
        isDeveloper: false,
        status: 'active' as const,
        roomProfileCompleted: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
    });

    if (repairedProfile.status === 'suspended') {
      try {
        await performSignOut();
      } catch {
        // Ignore signOut fallback errors.
      }
      clearCaches();
      throw new AuthOperationError(
        'تم إيقاف هذا الحساب من قِبل المطور ولا يمكن الدخول إليه حالياً.'
      );
    }

    if (deps?.updateAuthProfile) {
      try {
        await deps.updateAuthProfile(repairedProfile.displayName);
      } catch {
        // Non-fatal
      }
    } else if (
      auth.currentUser?.uid === signedInUid &&
      !auth.currentUser.displayName?.trim()
    ) {
      try {
        await updateProfile(auth.currentUser, {
          displayName: repairedProfile.displayName,
        });
      } catch {
        // Non-fatal
      }
    }

    return repairedProfile;
  } catch (err) {
    try {
      await performSignOut();
    } catch {
      // Ignore signOut fallback errors.
    }
    clearCaches();
    if (err instanceof AuthOperationError) {
      throw err;
    }
    throw new AuthOperationError(
      'بيانات هذا الحساب غير مكتملة أو لم يتم حجز المعرف الخاص به. تأكد من نشر قواعد Firestore أو احذف الحساب غير المكتمل وأعد التسجيل.',
      false,
      true
    );
  }
}

export interface DeleteIncompleteAccountInput {
  username?: string;
  password?: string;
}

export interface DeleteIncompleteAccountDeps {
  getCurrentUser?: () => { uid: string; delete: () => Promise<void> } | null;
  signInAuthUser?: (
    internalEmail: string,
    password: string
  ) => Promise<{ uid: string; delete: () => Promise<void> }>;
  fetchProfile?: (uid: string) => Promise<UserProfileRecord | null>;
  signOutUser?: () => Promise<void>;
  clearLocalCaches?: () => void;
}

export async function deleteIncompleteAccount(
  input?: DeleteIncompleteAccountInput,
  deps?: DeleteIncompleteAccountDeps
): Promise<void> {
  const clearCaches = deps?.clearLocalCaches ?? clearRoomLocalStorageCaches;
  const performSignOut =
    deps?.signOutUser ??
    (async () => {
      await signOut(auth);
    });

  let targetUser: { uid: string; delete: () => Promise<void> } | null =
    deps?.getCurrentUser ? deps.getCurrentUser() : auth.currentUser;

  const signInForDelete = async (): Promise<{
    uid: string;
    delete: () => Promise<void>;
  }> => {
    const rawUsername = input?.username?.trim() ?? '';
    const rawPassword = input?.password ?? '';
    if (!rawUsername || !rawPassword) {
      throw new AuthOperationError(
        'أدخل المعرف وكلمة السر في النموذج أدناه ثم اضغط «احذف حسابي غير المكتمل وأعد التسجيل».'
      );
    }
    const validated = validateUsernameInput(rawUsername);
    if (!validated.valid) {
      throw new AuthOperationError(validated.error ?? 'المعرف غير صالح.');
    }
    const hashId = await usernameToHashId(validated.usernameLower);
    const internalEmail = hashToInternalEmail(hashId);
    try {
      if (deps?.signInAuthUser) {
        return await deps.signInAuthUser(internalEmail, rawPassword);
      }
      const cred = await signInWithEmailAndPassword(
        auth,
        internalEmail,
        rawPassword
      );
      return cred.user;
    } catch (err) {
      throw mappedAuthError(err);
    }
  };

  if (!targetUser) {
    targetUser = await signInForDelete();
  }

  let existingProfile: UserProfileRecord | null = null;
  try {
    existingProfile = deps?.fetchProfile
      ? await deps.fetchProfile(targetUser.uid)
      : await fetchUserProfile(targetUser.uid);
  } catch {
    existingProfile = null;
  }

  if (existingProfile) {
    throw new AuthOperationError(
      'بيانات هذا الحساب مكتملة بالفعل ولا يُعدّ حساباً غير مكتمل.'
    );
  }

  try {
    await targetUser.delete();
  } catch (err) {
    const code =
      typeof (err as { code?: unknown })?.code === 'string'
        ? (err as { code: string }).code
        : '';
    if (
      code === 'auth/requires-recent-login' &&
      input?.username?.trim() &&
      input?.password
    ) {
      const refreshedUser = await signInForDelete();
      await refreshedUser.delete();
    } else if (code === 'auth/requires-recent-login') {
      throw new AuthOperationError(
        'لأسباب أمنية، أدخل المعرف وكلمة السر ثم أعد الضغط على «احذف حسابي غير المكتمل وأعد التسجيل».',
        false,
        false,
        { code: 'auth/requires-recent-login' }
      );
    } else {
      throw mappedAuthError(err);
    }
  }

  try {
    await performSignOut();
  } catch {
    // User is already deleted; ignore signOut error.
  }
  clearCaches();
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
      callback({
        authReady: true,
        user: null,
        profile: null,
        isOrphanAccount: false,
        profileError: null,
      });
      return;
    }

    const ref = doc(db, 'users', user.uid);
    profileUnsub = onSnapshot(
      ref,
      (snap) => {
        if (!snap.exists()) {
          // Do NOT fabricate a fake profile when users/{uid} is absent; expose
          // the orphan state explicitly so the user never appears logged in.
          callback({
            authReady: true,
            user,
            profile: null,
            isOrphanAccount: true,
            profileError:
              'بيانات هذا الحساب غير مكتملة (ملف المستخدم غير موجود في قاعدة البيانات).',
          });
          return;
        }
        const data = snap.data() as Record<string, unknown>;
        callback({
          authReady: true,
          user,
          profile: {
            ...mapUserProfileDoc(user.uid, data),
            displayName:
              typeof data.displayName === 'string'
                ? data.displayName
                : user.displayName || '',
          },
          isOrphanAccount: false,
          profileError: null,
        });
      },
      () => {
        callback({
          authReady: true,
          user,
          profile: null,
          isOrphanAccount: true,
          profileError:
            'بيانات هذا الحساب غير مكتملة أو تعذّر قراءة ملف الحساب من Firestore.',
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
