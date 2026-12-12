import {
  createUserWithEmailAndPassword,
  getRedirectResult,
  GoogleAuthProvider,
  linkWithRedirect,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithRedirect,
  signOut,
  updateProfile,
  type Unsubscribe,
  type User,
} from 'firebase/auth';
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
import { auth } from '../lib/firebase';
import { clearResumeState, type ResumeStore } from './resume';
import {
  apiFetch,
  ApiError,
  createPoller,
  isoToDateOrNull,
  type ApiFetchDeps,
} from './apiClient';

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
  // Single-session id (SPEC-SCR §1): the id of the one live session for
  // this account. Absent for accounts created before the feature shipped.
  activeSessionId?: string;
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
  // SPEC-CHATAPI-1.0.0 §8: last time this user read this room — the
  // watermark for the unread-mention «@» badge.
  lastReadAt?: Date | null;
  updatedAt: Date | null;
}

export interface AuthSessionState {
  authReady: boolean;
  user: User | null;
  profile: UserProfileRecord | null;
  isOrphanAccount?: boolean;
  profileError?: string | null;
  // SPEC-SCR §1: this session was signed out because the same account
  // signed in on another device/browser.
  isSessionExpelled?: boolean;
  // SPEC-SCR §3.5: a registration is in flight for this uid — the profile
  // file is being written, not genuinely missing. Never an orphan.
  isCreatingAccount?: boolean;
  // SPEC-CHATAPI-1.0.0 §9 F6: the profile READ failed (network/quota/
  // database) — a failed read is not evidence the file is missing, so
  // this is never an orphan. retryProfileLoad re-attempts the same
  // read without signing out or deleting anything.
  isProfileLoadFailed?: boolean;
  retryProfileLoad?: () => void;
}

// SPEC-CHATAPI-1.0.0 §9 F6 — the final honest text for a profile read
// failure. One clear message, no technical jargon (no «Firestore»,
// no «quota») in the UI.
export const PROFILE_LOAD_FAILED_MESSAGE =
  'تعذّر تحميل بيانات حسابك حالياً. تحقق من الاتصال ثم أعد المحاولة.';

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
      !session.isCreatingAccount &&
      // SPEC-CHATAPI-1.0.0 §9 F6: a failed read is not an orphan.
      session.isProfileLoadFailed !== true &&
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

// ---------------------------------------------------------------------------
// Single session per account (SPEC-SCR §1) + orphan flicker (SPEC-SCR §3.5)
// ---------------------------------------------------------------------------

// Exact expulsion message, shared by the watcher and any UI that renders it.
export const SESSION_EXPELLED_MESSAGE =
  'تم تسجيل الدخول إلى هذا الحساب من جهاز آخر';

export const SESSION_ID_LENGTH = 24;

const SESSION_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SESSION_STORAGE_KEY_PREFIX = 'apps_showcase_session_v1';

export function generateSessionId(
  length: number = SESSION_ID_LENGTH
): string {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let id = '';
  for (let i = 0; i < length; i++) {
    id += SESSION_ID_ALPHABET[bytes[i] % SESSION_ID_ALPHABET.length];
  }
  return id;
}

export interface SessionIdStore {
  get(uid: string): string | null;
  set(uid: string, id: string): void;
  remove(uid: string): void;
}

export function sessionStorageKey(uid: string): string {
  return `${SESSION_STORAGE_KEY_PREFIX}:${uid}`;
}

function defaultSessionIdStore(): SessionIdStore {
  return {
    get: (uid) => {
      try {
        if (typeof window === 'undefined') return null;
        return window.localStorage.getItem(sessionStorageKey(uid));
      } catch {
        return null;
      }
    },
    set: (uid, id) => {
      try {
        if (typeof window === 'undefined') return;
        window.localStorage.setItem(sessionStorageKey(uid), id);
      } catch {
        // Ignore storage unavailability.
      }
    },
    remove: (uid) => {
      try {
        if (typeof window === 'undefined') return;
        window.localStorage.removeItem(sessionStorageKey(uid));
      } catch {
        // Ignore storage unavailability.
      }
    },
  };
}

export function readLocalSessionId(
  uid: string,
  store: SessionIdStore = defaultSessionIdStore()
): string | null {
  try {
    return store.get(uid);
  } catch {
    return null;
  }
}

export function storeLocalSessionId(
  uid: string,
  id: string,
  store: SessionIdStore = defaultSessionIdStore()
): void {
  try {
    store.set(uid, id);
  } catch {
    // Ignore storage unavailability.
  }
}

export function clearLocalSessionId(
  uid: string,
  store: SessionIdStore = defaultSessionIdStore()
): void {
  try {
    store.remove(uid);
  } catch {
    // Ignore storage unavailability.
  }
}

export type SessionComparison = 'keep' | 'adopt' | 'expel';

/**
 * Decides what a profile snapshot means for the local session.
 * - both ids exist and differ → 'expel' (another device signed in).
 * - no local id but the server has one → 'adopt' (pre-feature session).
 * - anything else (match, or no server id yet) → 'keep'.
 */
export function compareSessionIds(
  serverSessionId?: string | null,
  localSessionId?: string | null
): SessionComparison {
  if (serverSessionId && localSessionId) {
    return serverSessionId === localSessionId ? 'keep' : 'expel';
  }
  if (serverSessionId && !localSessionId) {
    return 'adopt';
  }
  return 'keep';
}

// Uids whose session id is being rotated right now (inside login/register).
// A snapshot that still shows the old server id during that window must
// never expel the session that is doing the rotation.
const sessionRotationInFlight = new Set<string>();

export function markSessionRotationStarted(uid: string): void {
  sessionRotationInFlight.add(uid);
}

export function markSessionRotationFinished(uid: string): void {
  sessionRotationInFlight.delete(uid);
}

export function isSessionRotationInFlight(uid: string): boolean {
  return sessionRotationInFlight.has(uid);
}

// Uids with a registration in flight (SPEC-SCR §3.5): the Auth user exists
// but the profile transaction has not committed yet. A snapshot that finds
// no profile file during that window is "not yet written", never orphan.
const accountRegistrationInFlight = new Set<string>();

export function beginAccountRegistration(uid: string): void {
  accountRegistrationInFlight.add(uid);
}

export function endAccountRegistration(uid: string): void {
  accountRegistrationInFlight.delete(uid);
}

export function isAccountRegistrationInFlight(uid: string): boolean {
  return accountRegistrationInFlight.has(uid);
}

export interface RotateAccountSessionDeps {
  updateUserDoc?: (
    uid: string,
    patch: Record<string, unknown>
  ) => Promise<void>;
  sessionStore?: SessionIdStore;
  generateId?: () => string;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
}

/**
 * Best-effort rotation for the sign-in/register paths: a failed rotation
 * (e.g. the Firestore rules for activeSessionId not published yet) must
 * never fail a sign-in or registration that already succeeded. Returns
 * the new id, or undefined when the rotation did not land.
 */
export async function rotateAccountSessionBestEffort(
  uid: string,
  deps?: RotateAccountSessionDeps
): Promise<string | undefined> {
  try {
    return await rotateAccountSession(uid, deps);
  } catch {
    return undefined;
  }
}

/**
 * Rotates the account's session id: generate, store locally FIRST (so a
 * second tab in the same browser, which shares localStorage, never sees a
 * mismatch), then write the server copy. On failure the locally stored id
 * is removed again, so the next snapshot falls back to adoption instead
 * of a false expulsion. Throws on failure — callers that must not block
 * sign-in on a failed rotation catch it (the rules may lag the deploy).
 */
export async function rotateAccountSession(
  uid: string,
  deps?: RotateAccountSessionDeps
): Promise<string> {
  const store = deps?.sessionStore;
  markSessionRotationStarted(uid);
  try {
    // Seam path (tests): the caller writes the id through the injected
    // seam, exactly as before.
    if (deps?.updateUserDoc) {
      const id = deps?.generateId ? deps.generateId() : generateSessionId();
      storeLocalSessionId(uid, id, store);
      await deps.updateUserDoc(uid, {
        activeSessionId: id,
        updatedAt: new Date(),
      });
      return id;
    }
    // API path: POST /api/auth/session — the server generates the id
    // and returns it; the client stores the returned id locally.
    const payload = await apiFetch('/api/auth/session', {
      method: 'POST',
      body: {},
      fetchImpl: deps?.fetchImpl,
      getIdToken: deps?.getIdToken,
    });
    const id =
      typeof payload.activeSessionId === 'string'
        ? payload.activeSessionId
        : '';
    if (!id) {
      throw new Error('تعذر تدوير الجلسة حالياً.');
    }
    storeLocalSessionId(uid, id, store);
    return id;
  } catch (error) {
    clearLocalSessionId(uid, store);
    throw error;
  } finally {
    markSessionRotationFinished(uid);
  }
}

// Dates leave the API as ISO strings (SPEC-D1 D2).
const toDateOrNull = isoToDateOrNull;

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
    case 'auth/internal-error':
      message =
        'حدث خطأ داخلي في خدمة تسجيل الدخول. حاول مرة أخرى، وإن تكرر الخطأ أوقف VPN مؤقتاً ثم حاول.';
      break;
    case 'auth/unauthorized-domain':
      message =
        'نطاق هذا الموقع غير مصرّح به لتسجيل الدخول بـGoogle. أخبر المطوّر ليضيفه في إعدادات Firebase.';
      break;
    case 'auth/credential-already-in-use':
    case 'auth/account-exists-with-different-credential':
      message =
        'حساب Google هذا مرتبط بحساب آخر في المنصة. استخدم حساب Google آخر.';
      break;
    case 'auth/provider-already-linked':
      message = 'حساب Google مرتبط بحسابك أصلاً.';
      break;
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
      message = 'أُلغي تسجيل الدخول بـGoogle قبل اكتماله. حاول مرة أخرى.';
      break;
    case 'auth/web-storage-unsupported':
    case 'auth/operation-not-supported-in-this-environment':
      message =
        'متصفحك يحجب التخزين اللازم لتسجيل الدخول بـGoogle. اسمح بملفات تعريف الارتباط لهذا الموقع ثم حاول.';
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
  // SPEC-D1 S10: the third leg used to read a Firestore doc; it now
  // checks the app's own API (GET /api/auth/resolve-username) — the
  // data backend that must answer for sign-in to work.
  api: boolean;
}

export interface ProbeAuthConnectivityDeps {
  fetchOwnOrigin?: () => Promise<unknown>;
  fetchAuthServer?: () => Promise<unknown>;
  fetchApi?: () => Promise<unknown>;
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

// SPEC-D1 S10: the third probe leg checks the app's own API with a
// cheap public call. Any HTTP status proves the API server responded
// (even a 400 for the unknown username); only a network-style failure
// (fetch throwing) reads as unreachable.
async function defaultFetchApi(): Promise<unknown> {
  return fetch('/api/auth/resolve-username?username=ghost', {
    method: 'GET',
  });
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
    api: false,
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
        deps?.fetchApi ?? defaultFetchApi,
        timeoutMs
      ).then((value) => {
        result.api = value;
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
  if (result.internet && result.authServer && !result.api) {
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

export async function checkUsernameAvailable(
  username: string,
  deps?: ApiFetchDeps
): Promise<boolean> {
  const validated = validateUsernameInput(username);
  if (!validated.valid) {
    throw new AuthOperationError(validated.error ?? 'المعرف غير صالح.');
  }
  const payload = await apiFetch(
    `/api/auth/resolve-username?username=${encodeURIComponent(validated.usernameLower)}`,
    { auth: 'none', ...deps }
  );
  return payload.exists !== true;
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

  const username =
    typeof data.username === 'string' ? data.username : '';
  return {
    uid: typeof data.uid === 'string' ? data.uid : uid,
    username,
    // The API profile omits usernameLower; derive it the same way the
    // claim does (lower-cased username).
    usernameLower:
      typeof data.usernameLower === 'string' && data.usernameLower
        ? data.usernameLower
        : username.toLowerCase(),
    displayName: typeof data.displayName === 'string' ? data.displayName : '',
    isDeveloper: data.isDeveloper === true,
    status: data.status === 'suspended' ? 'suspended' : 'active',
    ...(typeof data.activeSessionId === 'string'
      ? { activeSessionId: data.activeSessionId }
      : {}),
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
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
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
    ...(deps?.updateUserDoc ? { updatedAt: new Date() } : {}),
  };

  if (normalized.avatarType === 'image' && normalized.avatarUrl) {
    patch.avatarUrl = normalized.avatarUrl;
  } else if (!deps?.updateUserDoc) {
    // The API clears avatarUrl on null (PATCH /api/users/me).
    patch.avatarUrl = null;
  }

  if (deps?.updateUserDoc) {
    await deps.updateUserDoc(uid, patch);
  } else {
    await apiFetch('/api/users/me', {
      method: 'PATCH',
      body: patch,
      fetchImpl: deps?.fetchImpl,
      getIdToken: deps?.getIdToken,
    });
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
  uid: string,
  deps?: ApiFetchDeps
): Promise<UserProfileRecord | null> {
  // GET /api/users/me is self-only (every caller passes the signed-in
  // uid); a missing profile or a uid that is not the caller maps to
  // null, preserving the old "no doc -> null" contract.
  try {
    const payload = await apiFetch('/api/users/me', { ...deps });
    const profile = payload.profile as Record<string, unknown> | undefined;
    if (!profile || typeof profile !== 'object') return null;
    return mapUserProfileDoc(uid, profile);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
      return null;
    }
    throw error;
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
  updateUserDoc?: (
    uid: string,
    patch: Record<string, unknown>
  ) => Promise<void>;
  sessionStore?: SessionIdStore;
  generateSessionIdFn?: () => string;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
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
      // Non-fatal; the API profile is authoritative for displayName.
    }

    createdUid = createdUser.uid;
    deleteCreatedUser = async () => {
      await createdUser.delete();
    };
  }

  // SPEC-D1 S10: the atomic reservation is the server's
  // claimUsernameBundle (POST /api/auth/claim-username) — it rejects a
  // taken username (409) and creates claim + profile together. The
  // Firestore transaction survives only as an injected seam (tests).
  const claimUsernameViaApi = async (): Promise<void> => {
    try {
      await apiFetch('/api/auth/claim-username', {
        method: 'POST',
        body: { username: validated.username },
        fetchImpl: deps?.fetchImpl,
        getIdToken: deps?.getIdToken,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        throw new AuthOperationError(
          'هذا المعرف مستخدم بالفعل، يرجى اختيار معرف آخر.'
        );
      }
      throw err;
    }
    if (displayName !== validated.username) {
      await apiFetch('/api/users/me', {
        method: 'PATCH',
        body: { displayName },
        fetchImpl: deps?.fetchImpl,
        getIdToken: deps?.getIdToken,
      });
    }
  };

  // SPEC-SCR §3.5: from this point the Auth user exists while the profile
  // file is not written yet — mark the registration in flight BEFORE the
  // transaction so the session watcher never calls this account orphan.
  // (The flag lands in the microtask right after Auth creation; the first
  // profile snapshot still needs a Firestore round trip, so it cannot
  // arrive before the flag.)
  if (createdUid) {
    beginAccountRegistration(createdUid);
  }

  try {
    if (deps?.clearLocalCaches) {
      deps.clearLocalCaches();
    } else {
      clearRoomLocalStorageCaches();
    }

    if (deps?.runRegistrationTransaction) {
      await deps.runRegistrationTransaction(async (ctx) => {
        // Always perform all reads inside the transaction before any writes.
        const usernameTaken = await ctx.usernameExists(hashId);
        if (usernameTaken) {
          throw new AuthOperationError(
            'هذا المعرف مستخدم بالفعل، يرجى اختيار معرف آخر.'
          );
        }

        const ts = new Date();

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
    } else {
      await claimUsernameViaApi();
    }

    // SPEC-SCR §1: rotate the session once the profile exists. Best
    // effort — a failed rotation (e.g. rules lagging the deploy) must
    // never fail a registration that already succeeded; the session
    // activates on the next explicit login instead.
    const rotatedSessionId = await rotateAccountSessionBestEffort(createdUid, {
      updateUserDoc: deps?.updateUserDoc,
      sessionStore: deps?.sessionStore,
      generateId: deps?.generateSessionIdFn,
      fetchImpl: deps?.fetchImpl,
      getIdToken: deps?.getIdToken,
    });

    return {
      uid: createdUid,
      username: validated.username,
      usernameLower: validated.usernameLower,
      displayName,
      isDeveloper: false,
      status: 'active',
      ...(rotatedSessionId ? { activeSessionId: rotatedSessionId } : {}),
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
  } finally {
    if (createdUid) {
      endAccountRegistration(createdUid);
    }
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
  updateUserDoc?: (
    uid: string,
    patch: Record<string, unknown>
  ) => Promise<void>;
  sessionStore?: SessionIdStore;
  generateSessionIdFn?: () => string;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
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
    throw new AuthOperationError(PROFILE_LOAD_FAILED_MESSAGE, false, false);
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
    // SPEC-SCR §1: explicit sign-in rotates the session id (best effort —
    // a failed rotation must never block a sign-in that already succeeded).
    await rotateAccountSessionBestEffort(signedInUid, {
      updateUserDoc: deps?.updateUserDoc,
      sessionStore: deps?.sessionStore,
      generateId: deps?.generateSessionIdFn,
      fetchImpl: deps?.fetchImpl,
      getIdToken: deps?.getIdToken,
    });
    return existingProfile;
  }

  // Orphan Auth account (users/{uid} missing, typically created when the
  // profile write failed): recreate username claim + profile instead of
  // kicking the user out. The API path re-claims the username (the
  // server's claim is idempotent for the same uid, so a legacy claim
  // row does not block the repair) and the claim creates the profile.
  const canRunRealTransaction =
    !deps?.signInAuthUser && !deps?.fetchProfile;

  const repairOrphanViaApi = async (): Promise<UserProfileRecord> => {
    const resolvedDisplayName =
      (authDisplayName ?? '')
        .trim()
        .slice(0, DISPLAY_NAME_CONSTRAINTS.maxLength) || validated.username;
    try {
      await apiFetch('/api/auth/claim-username', {
        method: 'POST',
        body: { username: validated.username },
        fetchImpl: deps?.fetchImpl,
        getIdToken: deps?.getIdToken,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        throw new AuthOperationError(
          'بيانات هذا الحساب غير مكتملة لأن المعرف محجوز لحساب آخر.',
          false,
          true
        );
      }
      throw err;
    }
    if (resolvedDisplayName !== validated.username) {
      await apiFetch('/api/users/me', {
        method: 'PATCH',
        body: { displayName: resolvedDisplayName },
        fetchImpl: deps?.fetchImpl,
        getIdToken: deps?.getIdToken,
      });
    }
    const profile = await fetchUserProfile(signedInUid, {
      fetchImpl: deps?.fetchImpl,
      getIdToken: deps?.getIdToken,
    });
    if (!profile) {
      throw new AuthOperationError(PROFILE_LOAD_FAILED_MESSAGE, false, false);
    }
    return profile;
  };

  const executeRepairTransaction: (<T>(
    fn: (ctx: RepairOrphanTxContext) => Promise<T>
  ) => Promise<T>) | null = deps?.runRepairTransaction
    ? deps.runRepairTransaction
    : null;

  if (!executeRepairTransaction && !canRunRealTransaction) {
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
    const repairedProfile = executeRepairTransaction
      ? await executeRepairTransaction(async (ctx) => {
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

          const ts = new Date();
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
        })
      : await repairOrphanViaApi();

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

    // SPEC-SCR §1: explicit sign-in rotates the session id (best effort —
    // a failed rotation must never block a sign-in that already succeeded).
    const rotatedSessionId = await rotateAccountSessionBestEffort(
      signedInUid,
      {
        updateUserDoc: deps?.updateUserDoc,
        sessionStore: deps?.sessionStore,
        generateId: deps?.generateSessionIdFn,
        fetchImpl: deps?.fetchImpl,
        getIdToken: deps?.getIdToken,
      }
    );

    return {
      ...repairedProfile,
      ...(rotatedSessionId ? { activeSessionId: rotatedSessionId } : {}),
    };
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
    // SPEC-CHATAPI-1.0.0 §9 F6: a failed transaction is a database
    // error, not proof the profile is missing — never the incomplete
    // message here either.
    throw new AuthOperationError(PROFILE_LOAD_FAILED_MESSAGE, false, false);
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


// --- Human/AI separation (Ali, 2026-12-12) ---------------------------------
// Google sign-in = human (sends from browser). Username/password =
// AI agent account (browses/reads, sends via API only). The type is
// derived from the sign-in method, never chosen by the user.
export type AccountKind = 'human' | 'ai';

export function accountKindOfUser(
  user: Pick<User, 'providerData' | 'email'> | null | undefined
): AccountKind {
  if (!user) return 'ai';
  const providers = (user.providerData ?? []).map((p) => p.providerId);
  if (providers.includes('google.com')) return 'human';
  if (providers.length === 0) return 'human'; // legacy/test shape
  return 'ai';
}

export function hasGoogleLinked(
  user: Pick<User, 'providerData'> | null | undefined
): boolean {
  return (user?.providerData ?? []).some((p) => p.providerId === 'google.com');
}

// May this session send from the browser? Humans yes; agents no;
// developer exempt until Google is linked (never lock Ali out).
export function maySendFromBrowser(session?: AuthSessionState | null): boolean {
  if (!session?.user) return false;
  if (session.profile?.isDeveloper === true) return true;
  return accountKindOfUser(session.user) === 'human';
}

function googleUsernameCandidates(email: string | null, displayName: string | null): string[] {
  const baseRaw = (email ?? '').split('@')[0] || displayName || 'user';
  let base = baseRaw.replace(/[^\p{L}\p{N}_.-]/gu, '').slice(0, 24);
  if (base.length < 2) base = `user${base}`;
  const out = [base];
  for (let i = 2; i <= 9; i++) out.push(`${base}${i}`.slice(0, 32));
  return out;
}

// --- Google redirect flow (Ali, 2026-12-12) ------------------------------
// Popup flow failed on Ali's phone with auth/internal-error (popup
// blocked / third-party storage partitioned on mobile). Redirect flow
// navigates the whole page to Google and back; the intent + return
// hash are stored first, and handleGoogleRedirectResult() completes
// the sign-in/link on the next app load.
export type GoogleRedirectIntent = 'signin' | 'link';

export interface GoogleRedirectStore {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface GoogleRedirectDeps {
  store?: GoogleRedirectStore | null;
  now?: () => number;
  currentHash?: () => string;
  restoreHash?: (hash: string) => void;
  startSignInRedirect?: () => Promise<void>;
  startLinkRedirect?: (user: User) => Promise<void>;
  getResult?: () => Promise<{ user: User } | null>;
  currentUser?: () => User | null;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
  probeDeps?: ProbeAuthConnectivityDeps;
}

export interface GoogleRedirectOutcome {
  intent: GoogleRedirectIntent;
  status: 'success' | 'error' | 'cancelled';
  message: string;
  profile?: UserProfileRecord;
}

export const GOOGLE_REDIRECT_INTENT_KEY =
  'apps-showcase:google-redirect-intent';
const GOOGLE_REDIRECT_INTENT_MAX_AGE_MS = 30 * 60 * 1000;

interface StoredGoogleIntent {
  intent: GoogleRedirectIntent;
  returnHash: string;
  startedAt: number;
}

function defaultGoogleRedirectStore(): GoogleRedirectStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readGoogleIntent(
  deps?: GoogleRedirectDeps
): StoredGoogleIntent | null {
  const store = deps?.store ?? defaultGoogleRedirectStore();
  if (!store) return null;
  try {
    const raw = store.getItem(GOOGLE_REDIRECT_INTENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredGoogleIntent>;
    if (parsed.intent !== 'signin' && parsed.intent !== 'link') return null;
    return {
      intent: parsed.intent,
      returnHash: typeof parsed.returnHash === 'string' ? parsed.returnHash : '',
      startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : 0,
    };
  } catch {
    return null;
  }
}

function writeGoogleIntent(
  intent: GoogleRedirectIntent,
  deps?: GoogleRedirectDeps
): void {
  const store = deps?.store ?? defaultGoogleRedirectStore();
  if (!store) return;
  try {
    const record: StoredGoogleIntent = {
      intent,
      returnHash:
        deps?.currentHash?.() ??
        (typeof window !== 'undefined' ? window.location.hash : ''),
      startedAt: deps?.now?.() ?? Date.now(),
    };
    store.setItem(GOOGLE_REDIRECT_INTENT_KEY, JSON.stringify(record));
  } catch {
    // Storage blocked: redirect still proceeds; the result handler
    // infers a sign-in completion when no intent is stored.
  }
}

function clearGoogleIntent(deps?: GoogleRedirectDeps): void {
  const store = deps?.store ?? defaultGoogleRedirectStore();
  try {
    store?.removeItem(GOOGLE_REDIRECT_INTENT_KEY);
  } catch {
    // ignore
  }
}

// Human sign-in start. Navigates away to Google; resolves null when
// the redirect has been initiated (the profile arrives after return,
// via handleGoogleRedirectResult). Throws an Arabic error only when
// the redirect itself cannot start.
export async function loginWithGoogle(
  deps?: GoogleRedirectDeps
): Promise<null> {
  writeGoogleIntent('signin', deps);
  try {
    if (deps?.startSignInRedirect) {
      await deps.startSignInRedirect();
    } else {
      await signInWithRedirect(auth, new GoogleAuthProvider());
    }
  } catch (err) {
    clearGoogleIntent(deps);
    throw await toAuthOperationError(err, deps?.probeDeps);
  }
  return null;
}

// Completes a Google sign-in after return: existing profile as-is; a
// first Google sign-in claims a username derived from the email and
// creates the profile (display name from Google).
async function completeGoogleSignIn(
  credUser: User,
  deps?: GoogleRedirectDeps
): Promise<UserProfileRecord> {
  clearRoomLocalStorageCaches();
  const existing = await fetchUserProfile(credUser.uid, deps).catch(() => null);
  if (existing) {
    if (existing.status === 'suspended') {
      await signOut(auth).catch(() => undefined);
      throw new AuthOperationError('تم إيقاف هذا الحساب من قِبل المطور ولا يمكن الدخول إليه حالياً.');
    }
    await rotateAccountSessionBestEffort(credUser.uid, {
      fetchImpl: deps?.fetchImpl,
      getIdToken: deps?.getIdToken,
    });
    return existing;
  }
  const displayName =
    (credUser.displayName ?? '').trim().slice(0, DISPLAY_NAME_CONSTRAINTS.maxLength) ||
    'مستخدم';
  for (const candidate of googleUsernameCandidates(credUser.email, credUser.displayName)) {
    try {
      await apiFetch('/api/auth/claim-username', {
        method: 'POST',
        body: { username: candidate },
        fetchImpl: deps?.fetchImpl,
        getIdToken: deps?.getIdToken,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) continue;
      throw err;
    }
    if (displayName !== candidate) {
      await apiFetch('/api/users/me', {
        method: 'PATCH',
        body: { displayName },
        fetchImpl: deps?.fetchImpl,
        getIdToken: deps?.getIdToken,
      }).catch(() => undefined);
    }
    const profile = await fetchUserProfile(credUser.uid, deps);
    if (profile) return profile;
    break;
  }
  throw new AuthOperationError('تعذر إكمال تسجيل الدخول بـGoogle حالياً. حاول مرة أخرى.');
}

// Link Google to the CURRENT account (Ali's existing username
// account keeps uid, powers, rooms and history). Navigates away to
// Google and back. Returns true when already linked (no redirect),
// false when the redirect has been initiated.
export async function linkGoogleToCurrentAccount(
  deps?: GoogleRedirectDeps
): Promise<boolean> {
  const user = deps?.currentUser ? deps.currentUser() : auth.currentUser;
  if (!user) throw new AuthOperationError('يلزم تسجيل الدخول أولاً.');
  if (hasGoogleLinked(user)) return true;
  writeGoogleIntent('link', deps);
  try {
    if (deps?.startLinkRedirect) {
      await deps.startLinkRedirect(user);
    } else {
      await linkWithRedirect(user, new GoogleAuthProvider());
    }
  } catch (err) {
    clearGoogleIntent(deps);
    throw await toAuthOperationError(err, deps?.probeDeps);
  }
  return false;
}

let googleRedirectResultPromise: Promise<GoogleRedirectOutcome | null> | null =
  null;

// Call once on app load. Returns null on an ordinary load (no Google
// return pending). On return from Google it completes the stored
// intent and reports an Arabic outcome for the UI banner. Errors
// with no stored intent are ignored silently so ordinary visitors
// never see a banner.
export function handleGoogleRedirectResult(
  deps?: GoogleRedirectDeps
): Promise<GoogleRedirectOutcome | null> {
  if (!deps && googleRedirectResultPromise) {
    return googleRedirectResultPromise;
  }
  const run = (async (): Promise<GoogleRedirectOutcome | null> => {
    const stored = readGoogleIntent(deps);
    const now = deps?.now?.() ?? Date.now();
    const fresh =
      stored !== null &&
      now - stored.startedAt <= GOOGLE_REDIRECT_INTENT_MAX_AGE_MS;
    let result: { user: User } | null;
    try {
      result = deps?.getResult
        ? await deps.getResult()
        : await getRedirectResult(auth);
    } catch (err) {
      clearGoogleIntent(deps);
      if (!fresh || !stored) return null;
      const mapped = await toAuthOperationError(err, deps?.probeDeps);
      return { intent: stored.intent, status: 'error', message: mapped.message };
    }
    if (!result?.user) {
      clearGoogleIntent(deps);
      if (!fresh || !stored) return null;
      return {
        intent: stored.intent,
        status: 'cancelled',
        message:
          stored.intent === 'link'
            ? 'لم يكتمل ربط Google. حاول مرة أخرى.'
            : 'لم يكتمل تسجيل الدخول بـGoogle. حاول مرة أخرى.',
      };
    }
    clearGoogleIntent(deps);
    const intent: GoogleRedirectIntent = fresh && stored ? stored.intent : 'signin';
    if (fresh && stored?.returnHash) {
      try {
        if (deps?.restoreHash) deps.restoreHash(stored.returnHash);
        else if (
          typeof window !== 'undefined' &&
          window.location.hash !== stored.returnHash
        ) {
          window.location.hash = stored.returnHash;
        }
      } catch {
        // Hash restore is best effort.
      }
    }
    try {
      if (intent === 'link') {
        await result.user.getIdToken(true).catch(() => undefined);
        return {
          intent,
          status: 'success',
          message: 'تم ربط Google بحسابك. حسابك الآن إنسان بكل صلاحياته كما هي.',
        };
      }
      const profile = await completeGoogleSignIn(result.user, deps);
      return {
        intent,
        status: 'success',
        message: 'تم تسجيل الدخول بـGoogle بنجاح.',
        profile,
      };
    } catch (err) {
      const mapped =
        err instanceof AuthOperationError
          ? err
          : await toAuthOperationError(err, deps?.probeDeps);
      return { intent, status: 'error', message: mapped.message };
    }
  })();
  if (!deps) googleRedirectResultPromise = run;
  return run;
}

export interface LogoutAccountDeps {
  getCurrentUid?: () => string | null;
  signOutUser?: () => Promise<void>;
  clearRoomCaches?: () => void;
  sessionStore?: SessionIdStore;
  resumeStore?: ResumeStore;
}

export async function logoutAccount(deps?: LogoutAccountDeps): Promise<void> {
  const uid = deps?.getCurrentUid
    ? deps.getCurrentUid()
    : (auth.currentUser?.uid ?? null);
  if (uid) {
    // SPEC-SCR §1/§3: logout drops the local session id and all resume
    // state for this account, so the next login starts clean.
    clearLocalSessionId(uid, deps?.sessionStore);
    clearResumeState(uid, deps?.resumeStore);
  }
  if (deps?.clearRoomCaches) {
    deps.clearRoomCaches();
  } else {
    clearRoomLocalStorageCaches();
  }
  if (deps?.signOutUser) {
    await deps.signOutUser();
  } else {
    await signOut(auth);
  }
}

export interface AuthSessionWatcherDeps {
  listenAuthState?: (
    onUser: (user: { uid: string; displayName?: string | null } | null) => void
  ) => Unsubscribe;
  listenProfile?: (
    uid: string,
    onProfile: (profile: UserProfileRecord | null) => void,
    onProfileError: () => void
  ) => Unsubscribe;
  signOutSession?: () => Promise<void>;
  sessionStore?: SessionIdStore;
  fetchImpl?: ApiFetchDeps['fetchImpl'];
  getIdToken?: ApiFetchDeps['getIdToken'];
}

export function subscribeAuthSession(
  callback: (session: AuthSessionState) => void,
  deps?: AuthSessionWatcherDeps
): Unsubscribe {
  let profileUnsub: Unsubscribe | null = null;
  // Latch: once the expelled state is delivered, the follow-up signed-out
  // auth event must not overwrite it with a plain logged-out state.
  let expelledDelivered = false;

  const sessionStore = deps?.sessionStore;
  const performSignOut =
    deps?.signOutSession ??
    (async () => {
      await signOut(auth);
    });

  const listenAuthState =
    deps?.listenAuthState ??
    ((onUser: (user: { uid: string; displayName?: string | null } | null) => void) =>
      onAuthStateChanged(auth, (user) => onUser(user)));

  // SPEC-D1 S10: the live profile listener becomes a poll of
  // GET /api/users/me every 60 s (plus an immediate first read). The
  // session-expulsion / orphan / F6 branches above are unchanged —
  // they only see profile values and read errors.
  const listenProfile =
    deps?.listenProfile ??
    ((
      uid: string,
      onProfile: (profile: UserProfileRecord | null) => void,
      onProfileError: () => void
    ): Unsubscribe =>
      createPoller(
        async () => {
          onProfile(await fetchUserProfile(uid, {
            fetchImpl: deps?.fetchImpl,
            getIdToken: deps?.getIdToken,
          }));
        },
        { intervalMs: 60_000, onError: () => onProfileError() }
      ));

  const asAuthUser = (user: {
    uid: string;
    displayName?: string | null;
  }): User => user as unknown as User;

  const handleProfileSnapshot = (
    user: { uid: string; displayName?: string | null },
    profile: UserProfileRecord | null
  ): void => {
    if (!profile) {
      // SPEC-SCR §3.5: no profile file — orphan ONLY when no registration
      // is in flight for this uid. While a registration is in flight the
      // file is being written, not missing.
      // Ordering assumption (fix round, REVIEW N8): the in-flight flag is set in the microtask right after Auth creation, before any profile read can arrive (a read needs an API round trip).
      if (isAccountRegistrationInFlight(user.uid)) {
        callback({
          authReady: true,
          user: asAuthUser(user),
          profile: null,
          isOrphanAccount: false,
          isCreatingAccount: true,
          profileError: null,
        });
        return;
      }
      callback({
        authReady: true,
        user: asAuthUser(user),
        profile: null,
        isOrphanAccount: true,
        profileError:
          'بيانات هذا الحساب غير مكتملة (ملف المستخدم غير موجود في قاعدة البيانات).',
      });
      return;
    }

    // SPEC-SCR §1: single-session enforcement. Skipped while this tab is
    // itself rotating the id (the snapshot still shows the old server id).
    if (!isSessionRotationInFlight(user.uid)) {
      const localId = readLocalSessionId(user.uid, sessionStore);
      const decision = compareSessionIds(profile.activeSessionId, localId);
      if (decision === 'adopt') {
        storeLocalSessionId(
          user.uid,
          profile.activeSessionId as string,
          sessionStore
        );
      } else if (decision === 'expel') {
        // Fix round (REVIEW N7): a second profile snapshot arriving
        // before the sign-out completes must not sign out (and deliver
        // the expelled state) a second time.
        if (expelledDelivered) return;
        expelledDelivered = true;
        void (async () => {
          try {
            await performSignOut();
          } catch {
            // The expulsion is delivered regardless; the sign-out itself
            // is best-effort (the rules check the auth token).
          }
          callback({
            authReady: true,
            user: null,
            profile: null,
            isOrphanAccount: false,
            isSessionExpelled: true,
            profileError: SESSION_EXPELLED_MESSAGE,
          });
        })();
        return;
      }
    }

    callback({
      authReady: true,
      user: asAuthUser(user),
      profile: {
        ...profile,
        displayName: profile.displayName || user.displayName || '',
      },
      isOrphanAccount: false,
      profileError: null,
    });
  };

  const handleProfileError = (user: {
    uid: string;
    displayName?: string | null;
  }): void => {
    if (isAccountRegistrationInFlight(user.uid)) {
      callback({
        authReady: true,
        user: asAuthUser(user),
        profile: null,
        isOrphanAccount: false,
        isCreatingAccount: true,
        profileError: null,
      });
      return;
    }
    // SPEC-CHATAPI-1.0.0 §9 F6 — HARD RULE: a failed read is never an
    // incomplete account. The profile may be perfectly healthy; only
    // the read failed (e.g. quota exhausted). Honest message + retry
    // only — no delete, no re-register.
    callback({
      authReady: true,
      user: asAuthUser(user),
      profile: null,
      isOrphanAccount: false,
      isProfileLoadFailed: true,
      profileError: PROFILE_LOAD_FAILED_MESSAGE,
      retryProfileLoad,
    });
  };

  // SPEC-CHATAPI-1.0.0 §9 F6: the retry re-subscribes the same profile
  // read for the current user — no sign-out, no delete, nothing else.
  let currentUser: { uid: string; displayName?: string | null } | null = null;
  const subscribeProfile = (user: {
    uid: string;
    displayName?: string | null;
  }): void => {
    if (profileUnsub) {
      profileUnsub();
      profileUnsub = null;
    }
    profileUnsub = listenProfile(
      user.uid,
      (profile) => handleProfileSnapshot(user, profile),
      () => handleProfileError(user)
    );
  };
  const retryProfileLoad = (): void => {
    if (!currentUser) return;
    subscribeProfile(currentUser);
  };

  const authUnsub = listenAuthState((user) => {
    if (profileUnsub) {
      profileUnsub();
      profileUnsub = null;
    }

    if (!user) {
      currentUser = null;
      if (expelledDelivered) return;
      callback({
        authReady: true,
        user: null,
        profile: null,
        isOrphanAccount: false,
        profileError: null,
      });
      return;
    }

    expelledDelivered = false;
    currentUser = user;
    subscribeProfile(user);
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
  // SPEC-D1 S10: resolving no-op. The server writes the user_rooms row
  // in the same bundle as the room action (create / approve / reject /
  // remove / settings), so the client no longer syncs entries itself;
  // the 60 s my-rooms poll in subscribeUserRooms picks the row up.
  // The export and signature stay so existing call sites compile
  // unchanged.
  void uid;
  void entry;
}

export function subscribeUserRooms(
  uid: string,
  onRooms: (rooms: UserRoomRecord[]) => void,
  onError?: (error: Error) => void,
  deps?: ApiFetchDeps
): Unsubscribe {
  // SPEC-D1 S10: the live rooms listener becomes a 60 s poll of
  // GET /api/my-rooms (§7.2) with a refresh on window focus. Mapping
  // (role normalisation, date parsing, updatedAt-desc sort with nulls
  // last) is unchanged from the listener version.
  const fetchOnce = async (): Promise<void> => {
    const payload = await apiFetch('/api/my-rooms', { ...deps });
    const rows = Array.isArray(payload.rooms) ? payload.rooms : [];
    const list: UserRoomRecord[] = (rows as Record<string, unknown>[])
      .map((data) => {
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
          roomId:
            typeof data.roomId === 'string'
              ? data.roomId
              : typeof data.id === 'string'
                ? data.id
                : '',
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
          lastReadAt: toDateOrNull(data.lastReadAt),
          updatedAt: toDateOrNull(data.updatedAt),
        };
      })
      .sort((a, b) => {
        const ta = a.updatedAt ? a.updatedAt.getTime() : Number.MAX_SAFE_INTEGER;
        const tb = b.updatedAt ? b.updatedAt.getTime() : Number.MAX_SAFE_INTEGER;
        return tb - ta;
      });
    onRooms(list);
  };
  const stop = createPoller(fetchOnce, {
    intervalMs: 60_000,
    onError: (error) => {
      if (onError) onError(error);
    },
  });
  void uid;
  return stop;
}