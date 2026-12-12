// SPEC-NOTIF-1.1.0 §6/§9 F1 (B5) — push subscription routes.
// POST /api/push-subscriptions { endpoint, p256dh, auth } — save (or
// refresh) this device's subscription for the calling user. The uid
// always comes from the ID token: a caller can never save a
// subscription for another user. DELETE removes one endpoint, but
// only when it belongs to the caller (a foreign or missing endpoint
// answers the same 404, so existence is never leaked).
import { base64UrlDecode } from './_lib/web-push.ts';
import { resolveKv } from './_lib/kv-d1.ts';
import { sha256Hex } from './_lib/notify-guard.ts';
import { isAllowedPushEndpoint } from './_lib/push-endpoint.ts';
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
  // SPEC-PUSHFIX-1.0.0: the server POSTs to this URL on every room
  // message, so only known push-service hosts may register — an
  // arbitrary https endpoint is a request amplifier, not a device.
  if (!isAllowedPushEndpoint(endpoint)) return null;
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

// SPEC-PUSHFIX-1.0.0 — registration rate limit. The legitimate client
// re-saves its subscription once per app open (refreshPushSubscription),
// so 20 valid registrations/hour per user is generous headroom while
// bounding churn abuse. Fixed-window counter in the D1-backed KV store,
// same shape as the room-media upload limit; fail-open like every other
// limiter here (SPEC-ROOMMSGS-1.0.0 §3.1) — a store outage must not
// brick notifications. The per-user subscription cap in the store is
// the hard bound; this only slows rotation.
export const PUSH_REGISTRATION_LIMIT_PER_HOUR = 20;
const REGISTRATION_WINDOW_MS = 60 * 60 * 1000;

async function checkRegistrationRateLimit(
  env: any,
  deps: PushSubscriptionDeps,
  uid: string
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const kv = deps.kv ?? resolveKv(env);
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  const nowMs = deps.nowMs ?? Date.now();
  const bucket = Math.floor(nowMs / REGISTRATION_WINDOW_MS);
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil(((bucket + 1) * REGISTRATION_WINDOW_MS - nowMs) / 1000)
  );
  try {
    const key = `push-registrations:${await sha256Hex(`uid:${uid}`)}:${bucket}`;
    const raw = await kv.get(key);
    const count = raw ? Number(raw) || 0 : 0;
    if (count >= PUSH_REGISTRATION_LIMIT_PER_HOUR) {
      return { allowed: false, retryAfterSeconds };
    }
    await kv.put(key, String(count + 1), {
      expirationTtl: Math.max(60, retryAfterSeconds),
    });
    return { allowed: true, retryAfterSeconds: 0 };
  } catch {
    return { allowed: true, retryAfterSeconds: 0 };
  }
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
  const rate = await checkRegistrationRateLimit(env, deps, authed.uid);
  if (!rate.allowed) {
    return {
      status: 429,
      payload: {
        ok: false,
        error: 'سجّلت اشتراكات كثيرة في وقت قصير — انتظر قليلاً ثم حاول مرة أخرى.',
        retryAfterSeconds: rate.retryAfterSeconds,
      },
    };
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
