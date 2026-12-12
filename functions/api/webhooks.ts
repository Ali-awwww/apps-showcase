// SPEC-CHATAPI-1.0.0 §9 F4 + §8 — webhook registration.
// POST /api/webhooks { url, rooms, name? } + Firebase ID token: validates
// the URL (HTTPS + public only), checks the caller is an approved member
// of every listed room, generates the secret, and stores the webhook
// under users/{uid}/webhooks/{id} and the secret server-side under
// webhookSecrets/{id}. The full secret is returned ONCE.
// DELETE /api/webhooks { webhookId } + Firebase ID token: revokes it
// (deletes both docs). Kill-switch: create is gated on webhooksEnabled;
// delete is NOT gated (a kill must never trap a webhook).
// DEVIATION from spec §8: webhookSecrets/{id} stores the raw secret in
// addition to secretHash. A hash-only store cannot sign HMAC — the
// server would have nothing to sign with. The doc is server-only
// (rules: allow read, write: if false), so the security property — the
// secret never leaves the server after creation — is preserved.
import { isStoreError } from './_lib/chat-store.ts';
import { isApprovedMemberOrCreator } from './_lib/membership.ts';
import {
  isChatApiFlagEnabled,
  resolveChatStore,
  sha256Hex,
  verifyFirebaseIdToken,
  type GuardDeps,
} from './_lib/notify-guard.ts';
import { isPublicHttpsWebhookUrl } from './_lib/webhook-deliver.ts';
import { resolveKv } from './_lib/kv-d1.ts';
import { checkWebhookCreationLimits } from './_lib/webhook-limits.ts';

function jsonResponse(payload: unknown, status = 200): Response {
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

// REV-B2: WebCrypto only — this file used to import the Node crypto
// module, and Cloudflare Pages Functions run WITHOUT nodejs_compat, so
// POST/DELETE /api/webhooks would 500 in production while every Bun
// test stayed green. Same pattern as generateBotTokenText in bot-tokens.ts.
export function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBase64Url(32)}`;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface WebhooksResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface WebhooksDeps extends GuardDeps {
  generateSecret?: () => string;
  generateId?: () => string;
}

async function requireUid(
  authHeader: string | null | undefined,
  deps: WebhooksDeps
): Promise<string | null> {
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token || token.startsWith('chat_')) return null;
  return verifyFirebaseIdToken(token, deps);
}

function isValidRoomList(rooms: unknown): rooms is string[] {
  return (
    Array.isArray(rooms) &&
    rooms.length > 0 &&
    rooms.length <= 20 &&
    rooms.every((r) => typeof r === 'string' && ID_PATTERN.test(r.trim()))
  );
}

export async function handleCreateWebhook(
  env: any,
  body: { url?: unknown; rooms?: unknown; name?: unknown },
  authHeader: string | null | undefined,
  deps: WebhooksDeps = {}
): Promise<WebhooksResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const uid = await requireUid(authHeader, deps);
  if (!uid) {
    return { status: 401, payload: { ok: false, error: 'يلزم تسجيل الدخول أولاً.' } };
  }
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  try {
    if (!(await isChatApiFlagEnabled(store, 'webhooksEnabled'))) {
      return {
        status: 503,
        payload: { ok: false, error: 'الويبهوكات غير مفعّلة حالياً.' },
      };
    }
    const url = typeof body?.url === 'string' ? body.url.trim() : '';
    if (!isPublicHttpsWebhookUrl(url)) {
      return {
        status: 400,
        payload: {
          ok: false,
          error: 'الرابط غير صالح: يجب أن يكون رابط HTTPS عاماً (لا localhost ولا عناوين خاصة).',
        },
      };
    }
    if (!isValidRoomList(body?.rooms)) {
      return { status: 400, payload: { ok: false, error: 'حدّد غرفة واحدة على الأقل.' } };
    }
    const rooms = (body.rooms as string[]).map((r) => r.trim());
    const name =
      typeof body?.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 60)
        : 'ويبهوك';
    // Membership of every listed room (the webhook may only watch rooms
    // the caller belongs to — Q9 scope). SPEC-FIX2: the room creator
    // counts as an approved member (creatorUid on the room doc).
    for (const roomId of rooms) {
      if (!(await isApprovedMemberOrCreator(store, roomId, uid))) {
        return {
          status: 403,
          payload: { ok: false, error: `لست عضواً معتمداً في الغرفة ${roomId}.` },
        };
      }
    }
    // Per-account cap (10 live webhooks) + creation rate limit
    // (10/hour), reserved before creation and refunded if it fails.
    const gate = await checkWebhookCreationLimits(
      store,
      deps.kv ?? resolveKv(env),
      uid,
      nowMs
    );
    if (!gate.ok) {
      return {
        status: gate.status,
        payload: {
          ok: false,
          error: gate.error,
          code: gate.code,
          ...(gate.retryAfterSeconds
            ? { retryAfterSeconds: gate.retryAfterSeconds }
            : {}),
        },
      };
    }
    const webhookId =
      deps.generateId?.() ?? `wh_${randomBase64Url(12)}`;
    const secret = deps.generateSecret?.() ?? generateWebhookSecret();
    // REVIEW-FIX4 N2 — a failed create must not answer 201 with a
    // secret that was never stored. SPEC-D1 D10 — both rows in one
    // batch() on D1.
    let ok: boolean;
    try {
      ok = await store.createWebhookPair(
        uid,
        webhookId,
        {
          url,
          rooms,
          name,
          enabled: true,
          status: 'active',
          consecutiveFailures: 0,
          createdAt: new Date(nowMs),
        },
        {
          ownerUid: uid,
          secret,
          secretHash: await sha256Hex(secret),
          createdAt: new Date(nowMs),
        }
      );
    } catch (e) {
      await gate.release();
      throw e;
    }
    if (!ok) {
      await gate.release();
      return { status: 503, payload: { ok: false, error: 'تعذر إنشاء الويبهوك حالياً.' } };
    }
    // The full secret is shown ONCE — it never leaves the server again.
    return {
      status: 201,
      payload: { ok: true, webhookId, secret },
    };
  } catch (e) {
    // SPEC-FIX4 defect 6 — a failed Firestore read is a 500,
    // never a wrong 404/403 or a silently skipped step. Only
    // the backend failure is caught; anything else propagates.
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر إنشاء الويبهوك حالياً.' },
      };
    }
    throw e;
  }
}

export async function handleDeleteWebhook(
  env: any,
  body: { webhookId?: unknown },
  authHeader: string | null | undefined,
  deps: WebhooksDeps = {}
): Promise<WebhooksResult> {
  const uid = await requireUid(authHeader, deps);
  if (!uid) {
    return { status: 401, payload: { ok: false, error: 'يلزم تسجيل الدخول أولاً.' } };
  }
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  const webhookId =
    typeof body?.webhookId === 'string' ? body.webhookId.trim() : '';
  if (!ID_PATTERN.test(webhookId)) {
    return { status: 400, payload: { ok: false, error: 'معرّف الويبهوك غير صالح.' } };
  }
  try {
    const existing = await store.getUserWebhook(uid, webhookId);
    if (!existing) {
      return { status: 404, payload: { ok: false, error: 'الويبهوك غير موجود.' } };
    }
    // Delete is deliberately NOT gated on the kill-switch.
    await store.deleteWebhookPair(uid, webhookId);
    return { status: 200, payload: { ok: true, deleted: true } };
  } catch (e) {
    // SPEC-FIX4 defect 6 — a failed backend read is a 500,
    // never a wrong 404/403 or a silently skipped step. Only
    // the backend failure is caught; anything else propagates.
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر حذف الويبهوك حالياً.' },
      };
    }
    throw e;
  }
}

export async function onRequestGet(context: any): Promise<Response> {
  let result;
  try {
    const { listMyWebhooks } = await import('./_lib/rooms-api.ts');
    result = await listMyWebhooks(
      context?.env,
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تحميل الويبهوكات حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}

export async function onRequestPost(context: any): Promise<Response> {
  let body: { url?: unknown; rooms?: unknown; name?: unknown };
  try {
    body = (await context.request.json()) as { url?: unknown; rooms?: unknown; name?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال الرابط والغرف بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await handleCreateWebhook(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      {}
    );
  } catch {
    // REVIEW-FIX4 N1 — defensive catch-all (see room-messages.ts).
    return jsonResponse({ ok: false, error: 'تعذر إنشاء الويبهوك حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}

export async function onRequestDelete(context: any): Promise<Response> {
  let body: { webhookId?: unknown };
  try {
    body = (await context.request.json()) as { webhookId?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال معرّف الويبهوك بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await handleDeleteWebhook(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      {}
    );
  } catch {
    // REVIEW-FIX4 N1 — defensive catch-all (see room-messages.ts).
    return jsonResponse({ ok: false, error: 'تعذر حذف الويبهوك حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
