// SPEC-CHATAPI-1.0.0 §3.2 (M7) + SPEC-NOTIF-1.1.0 §9 F2 —
// POST /api/notify { roomId, messageId } + Firebase ID token, called
// by the sender's client right after a message write succeeds.
// The function: verifies the caller IS the message author, dedupes by
// messageId (KV), updates the read-API fast-path pointer
// room-latest:{roomId} (SPEC-CHATAPI §9 F2), fans out to webhooks
// (SPEC-CHATAPI §9 F4) when webhooksEnabled, and sends Web Push
// notifications (SPEC-NOTIF-1.1.0) when pushEnabled. The response
// carries the real push outcome in `push: { status, sent, failed }`.
// A failed /api/notify call never blocks the message itself (the client
// retries silently in the background; the next poll reads the message
// from Firestore anyway).
import { isStoreError } from './_lib/chat-store.ts';
import { isApprovedMemberOrCreator } from './_lib/membership.ts';
import {
  resolveChatStore,
  verifyFirebaseIdToken,
  type GuardDeps,
} from './_lib/notify-guard.ts';
import { afterMessageWritten } from './_lib/after-message-written.ts';
import { validMediaDurationSec } from './_lib/message-display.ts';
import { resolveKv } from './_lib/kv-d1.ts';
import { sanitizeRoomMediaUrl } from './_lib/room-media.ts';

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

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface NotifyResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface NotifyDeps extends GuardDeps {
  kv?: any;
  deliverFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export async function handleNotify(
  env: any,
  body: { roomId?: unknown; messageId?: unknown },
  authHeader: string | null | undefined,
  deps: NotifyDeps = {}
): Promise<NotifyResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) {
    return { status: 401, payload: { ok: false, error: 'يلزم تسجيل الدخول أولاً.' } };
  }
  const idToken = header.slice(7).trim();
  if (!idToken || idToken.startsWith('chat_')) {
    return { status: 401, payload: { ok: false, error: 'يلزم رمز هوية صالح.' } };
  }
  const uid = await verifyFirebaseIdToken(idToken, deps);
  if (!uid) {
    return { status: 401, payload: { ok: false, error: 'يلزم رمز هوية صالح.' } };
  }
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  const roomId = typeof body?.roomId === 'string' ? body.roomId.trim() : '';
  const messageId = typeof body?.messageId === 'string' ? body.messageId.trim() : '';
  if (!ID_PATTERN.test(roomId) || !ID_PATTERN.test(messageId)) {
    return { status: 400, payload: { ok: false, error: 'معرّف الغرفة أو الرسالة غير صالح.' } };
  }
  try {
    const message = await store.getMessage(roomId, messageId);
    if (!message) {
      return { status: 404, payload: { ok: false, error: 'الرسالة غير موجودة.' } };
    }
    const senderUid = typeof message.data.senderUid === 'string' ? message.data.senderUid : '';
    if (senderUid !== uid) {
      return { status: 403, payload: { ok: false, error: 'المنادي ليس كاتب الرسالة.' } };
    }
    const room = await store.getRoom(roomId);
    if (!room) {
      return { status: 404, payload: { ok: false, error: 'الغرفة غير موجودة.' } };
    }
    // SPEC-FIX3 defect 4/5 break A: the old inline userId runQuery here
    // rejected plain members whose doc carries no userId (and creators
    // with no member doc at all). Use the shared helper — the room doc
    // is already fetched above, so this adds no extra read.
    if (!(await isApprovedMemberOrCreator(store, roomId, uid, room))) {
      return { status: 403, payload: { ok: false, error: 'لست عضواً معتمداً في هذه الغرفة.' } };
    }

    const kv = deps.kv ?? resolveKv(env);
    // SPEC-WRITEAPI §8.1 — the post-write block now lives in the shared
    // helper (same dedupe key, same pointer, same fan-out). Observable
    // behaviour is unchanged: a fan-out backend failure still answers
    // 500 via the FirestoreRestError catch below (the §8.2 asymmetry —
    // only the write handler downgrades it to webhooks: {status:'error'}).
    // SPEC-MEDIAURL-1.0.0: a stored foreign mediaUrl (pre-guard rows)
    // is never fanned out to webhook receivers; mediaType stays so
    // the voice display-text fallback still applies.
    const safeMediaUrl =
      typeof message.data.mediaType === 'string'
        ? sanitizeRoomMediaUrl(env, message.data.mediaUrl)
        : undefined;
    const mentions = Array.isArray(message.data.mentions)
      ? (message.data.mentions as unknown[]).filter((m): m is string => typeof m === 'string')
      : [];
    const after = await afterMessageWritten(
      store,
      kv,
      roomId,
      typeof room.data.name === 'string' ? room.data.name : roomId,
      {
        id: messageId,
        senderName: typeof message.data.senderName === 'string' ? message.data.senderName : '',
        senderUid,
        text: typeof message.data.text === 'string' ? message.data.text : '',
        ts: message.data.ts instanceof Date ? message.data.ts : null,
        mentions,
        ...(message.data.viaApi === true ? { viaApi: true as const } : {}),
        ...(typeof message.data.mediaType === 'string'
          ? {
              mediaType: message.data.mediaType,
              ...(safeMediaUrl ? { mediaUrl: safeMediaUrl } : {}),
              ...(validMediaDurationSec(message.data.mediaDurationSec) !==
              undefined
                ? {
                    mediaDurationSec: validMediaDurationSec(
                      message.data.mediaDurationSec
                    ),
                  }
                : {}),
            }
          : {}),
      },
      { deliverFetch: deps.deliverFetch, sleep: deps.sleep, nowMs, env }
    );
    if (after.deduped) {
      return {
        status: 200,
        payload: { ok: true, deduped: true, push: after.push, tasksCreated: after.tasksCreated },
      };
    }

    return {
      status: 200,
      payload: {
        ok: true,
        deduped: false,
        webhooks: after.webhooks,
        // SPEC-NOTIF-1.1.0 §9 F2 — the real push outcome replaces the
        // old fcm: { status: 'not-built' } boundary. A push failure
        // never fails this call: afterMessageWritten swallows it and
        // reports push.status 'skipped' (or 'disabled' when the
        // kill-switch is off).
        push: after.push,
        tasksCreated: after.tasksCreated,
      },
    };
  } catch (e) {
    // SPEC-FIX4 defect 6 — a failed Firestore read is a 500,
    // never a wrong 404/403 or a silently skipped step. Only
    // the backend failure is caught; anything else propagates.
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر إرسال الإشعار حالياً.' },
      };
    }
    throw e;
  }
}

export async function onRequestPost(context: any): Promise<Response> {
  let body: { roomId?: unknown; messageId?: unknown };
  try {
    body = (await context.request.json()) as { roomId?: unknown; messageId?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال معرّف الغرفة والرسالة بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await handleNotify(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    // REVIEW-FIX4 N1 — same defensive catch-all as the room-messages
    // thin route: a non-FirestoreRestError escape (e.g. a transport
    // failure) answers JSON 500, never an uncaught exception.
    return jsonResponse({ ok: false, error: 'تعذر إرسال الإشعار حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
