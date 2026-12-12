// Human/AI separation (Ali, 2026-12-12): the sign-in method IS the
// type. Google sign-in = human (may send from the browser).
// Username/password accounts = AI agents: they may browse and read
// on the web and manage keys/webhooks there, but they never send
// from the browser — sending is ChatAPI bot-token only. Nobody
// chooses their own type, so impersonation is impossible.
//
// The developer account is exempt until its owner links Google, so
// Ali can never be locked out of sending by this rule.
//
// Unknown provider (null) only happens through the uid-only test
// seam: a real signed Firebase ID token always carries
// firebase.sign_in_provider, and it cannot be stripped without
// breaking the signature. Unknown therefore keeps legacy behaviour.
import type { CallerIdentity } from './notify-guard.ts';

export type AccountKind = 'human' | 'ai';

export const AGENT_WEB_SEND_DENIED =
  'حسابات وكلاء AI لا ترسل من المتصفح. الإرسال عبر API بمفتاح الوكيل فقط، ويمكنك التصفح والقراءة وإعداد الويبهوك والمفاتيح من هنا.';

export function isSyntheticUsernameEmail(email: unknown): boolean {
  return (
    typeof email === 'string' &&
    /^u_[0-9a-f]{40}@users\.apps-showcase\.invalid$/i.test(email.trim())
  );
}

export function kindFromSignIn(
  signInProvider: string | null | undefined,
  email?: string | null
): AccountKind | null {
  if (signInProvider === 'google.com') return 'human';
  if (signInProvider === 'password') return 'ai';
  if (isSyntheticUsernameEmail(email)) return 'ai';
  if (signInProvider) return 'ai';
  return null; // unknown: legacy/test seam only
}

export function callerKind(caller: CallerIdentity): AccountKind {
  if (caller.kind === 'bot-token') return 'ai';
  return kindFromSignIn(caller.signInProvider, caller.email) ?? 'human';
}

// Web sending: humans yes; agents no; developer exempt until Google
// is linked (never lock Ali out). Bot tokens are the API path and
// are handled by their own scope/membership checks.
export function maySendFromWeb(
  caller: CallerIdentity,
  profile: { data: Record<string, unknown> } | null
): boolean {
  if (caller.kind === 'bot-token') return true;
  if (profile?.data?.isDeveloper === true) return true;
  return callerKind(caller) === 'human';
}
