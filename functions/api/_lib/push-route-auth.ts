// SPEC-NOTIF-1.1.0 §6 (B5) — shared seam for the thin push routes
// (push-subscriptions / push-mutes / push-settings): the same Bearer
// Firebase-ID-token authentication as /api/notify (bot tokens are
// rejected — a push subscription belongs to a signed-in user, never
// to a bot token) and the same JSON + CORS response shape.
import { resolveChatStore, verifyFirebaseIdToken, type GuardDeps } from './notify-guard.ts';
import type { ChatStore } from './chat-store.ts';

export type { GuardDeps };

export function pushJsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': 'https://apps-showcase.pages.dev',
    },
  });
}

export const PUSH_UNAUTHORIZED = { ok: false, error: 'يلزم تسجيل الدخول أولاً.' };
export const PUSH_SERVICE_UNAVAILABLE = { ok: false, error: 'الخدمة غير مهيأة حالياً.' };

// Returns the caller's uid, or null when the call is unauthenticated
// (no Bearer, a chat_ bot token, or an unverifiable ID token).
export async function authenticatePushCaller(
  authHeader: string | null | undefined,
  deps: GuardDeps = {}
): Promise<string | null> {
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const idToken = header.slice(7).trim();
  if (!idToken || idToken.startsWith('chat_')) return null;
  return verifyFirebaseIdToken(idToken, deps);
}

// Authenticate + resolve the store, or return the error response the
// handler should answer with. Returns { uid, store } on success.
export async function authenticatePushRoute(
  env: any,
  authHeader: string | null | undefined,
  deps: GuardDeps = {}
): Promise<
  | { uid: string; store: ChatStore }
  | { error: { status: number; payload: Record<string, unknown> } }
> {
  const uid = await authenticatePushCaller(authHeader, deps);
  if (!uid) return { error: { status: 401, payload: PUSH_UNAUTHORIZED } };
  const store = await resolveChatStore(env, deps);
  if (!store) return { error: { status: 503, payload: PUSH_SERVICE_UNAVAILABLE } };
  return { uid, store };
}
