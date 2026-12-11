// SPEC-NOTIF-1.1.0 §6/§9 F1 (B5) — push subscription routes.
// POST /api/push-subscriptions { endpoint, p256dh, auth } — save (or
// refresh) this device's subscription for the calling user. The uid
// always comes from the ID token: a caller can never save a
// subscription for another user. DELETE removes one endpoint, but
// only when it belongs to the caller (a foreign or missing endpoint
// answers the same 404, so existence is never leaked).
import { base64UrlDecode } from './_lib/web-push.ts';
import {
  authenticatePushRoute,
  pushJsonResponse,
  type GuardDeps,
} from './_lib/push-route-auth.ts';

export interface PushSubscriptionResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface PushSubscriptionDeps extends GuardDeps {
  nowMs?: number;
}

function validSubscription(body: {
  endpoint?: unknown;
  p256dh?: unknown;
  auth?: unknown;
}): { endpoint: string; p256dh: string; auth: string } | null {
  if (typeof body?.endpoint !== 'string' || typeof body?.p256dh !== 'string' || typeof body?.auth !== 'string') {
    return null;
  }
  const endpoint = body.endpoint.trim();
  if (endpoint.length === 0 || endpoint.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  let p256dhBytes: Uint8Array;
  let authBytes: Uint8Array;
  try {
    p256dhBytes = base64UrlDecode(body.p256dh);
    authBytes = base64UrlDecode(body.auth);
  } catch {
    return null;
  }
  // An uncompressed P-256 point: 65 bytes starting with 0x04. The auth
  // secret is exactly 16 bytes (RFC 8291 §3.2).
  if (p256dhBytes.length !== 65 || p256dhBytes[0] !== 0x04) return null;
  if (authBytes.length !== 16) return null;
  return { endpoint, p256dh: body.p256dh, auth: body.auth };
}

export async function handlePushSubscriptionPost(
  env: any,
  body: { endpoint?: unknown; p256dh?: unknown; auth?: unknown },
  authHeader: string | null | undefined,
  deps: PushSubscriptionDeps = {}
): Promise<PushSubscriptionResult> {
  const authed = await authenticatePushRoute(env, authHeader, deps);
  if ('error' in authed) return authed.error;
  const sub = validSubscription(body);
  if (!sub) {
    return { status: 400, payload: { ok: false, error: 'بيانات الاشتراك غير صالحة.' } };
  }
  await authed.store.upsertPushSubscription(
    { endpoint: sub.endpoint, uid: authed.uid, p256dh: sub.p256dh, auth: sub.auth },
    deps.nowMs ?? Date.now()
  );
  return { status: 200, payload: { ok: true } };
}

export async function handlePushSubscriptionDelete(
  env: any,
  body: { endpoint?: unknown },
  authHeader: string | null | undefined,
  deps: PushSubscriptionDeps = {}
): Promise<PushSubscriptionResult> {
  const authed = await authenticatePushRoute(env, authHeader, deps);
  if ('error' in authed) return authed.error;
  const endpoint = typeof body?.endpoint === 'string' ? body.endpoint.trim() : '';
  if (!endpoint) {
    return { status: 400, payload: { ok: false, error: 'معرّف الاشتراك غير صالح.' } };
  }
  const mine = await authed.store.listPushSubscriptions(authed.uid);
  if (!mine.some((s) => s.endpoint === endpoint)) {
    return { status: 404, payload: { ok: false, error: 'الاشتراك غير موجود.' } };
  }
  await authed.store.deletePushSubscription(endpoint);
  return { status: 200, payload: { ok: true } };
}

async function readBody(request: any): Promise<Record<string, unknown> | null> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function onRequestPost(context: any): Promise<Response> {
  const body = await readBody(context.request);
  if (!body) {
    return pushJsonResponse({ ok: false, error: 'يرجى إرسال بيانات الاشتراك بشكل صحيح.' }, 400);
  }
  let result: PushSubscriptionResult;
  try {
    result = await handlePushSubscriptionPost(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      {}
    );
  } catch {
    return pushJsonResponse({ ok: false, error: 'تعذر حفظ الاشتراك حالياً.' }, 500);
  }
  return pushJsonResponse(result.payload, result.status);
}

export async function onRequestDelete(context: any): Promise<Response> {
  const body = await readBody(context.request);
  if (!body) {
    return pushJsonResponse({ ok: false, error: 'يرجى إرسال معرّف الاشتراك بشكل صحيح.' }, 400);
  }
  let result: PushSubscriptionResult;
  try {
    result = await handlePushSubscriptionDelete(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      {}
    );
  } catch {
    return pushJsonResponse({ ok: false, error: 'تعذر حذف الاشتراك حالياً.' }, 500);
  }
  return pushJsonResponse(result.payload, result.status);
}
