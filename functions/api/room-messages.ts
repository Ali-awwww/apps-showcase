// SPEC-CHATAPI-1.0.0 §9 F2 — GET /api/room-messages (thin handler; the
// core lives in _lib/room-messages.ts so tests can drive it directly).
// SPEC-WRITEAPI-1.0.0 §5 — POST/PATCH/DELETE on the same route: send,
// edit and delete messages as the token owner. Same thin-handler shape
// as onRequestGet (bot-tokens.ts is the multi-method precedent); the
// route never reads query params for auth — only Authorization: Bearer.
import {
  fetchRoomMessagesPage,
  handleDeleteMessage,
  handleEditMessage,
  handleSendMessage,
  type WriteMessageBody,
} from './_lib/room-messages.ts';
import { resolveKv } from './_lib/kv-d1.ts';

function jsonResponse(payload: unknown, status = 200, retryAfter?: number): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': 'https://apps-showcase.pages.dev',
  };
  if (retryAfter !== undefined) headers['Retry-After'] = String(retryAfter);
  return new Response(JSON.stringify(payload), { status, headers });
}

export async function onRequestGet(context: any): Promise<Response> {
  const url = new URL(context.request.url);
  const limitRaw = url.searchParams.get('limit');
  try {
    const result = await fetchRoomMessagesPage(
      context?.env,
      {
        roomId: url.searchParams.get('roomId') ?? '',
        after: url.searchParams.get('after') ?? undefined,
        limit: limitRaw !== null ? Number(limitRaw) : undefined,
        latest: url.searchParams.get('latest') === '1',
        senderUid: url.searchParams.get('senderUid') ?? undefined,
      },
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
    return jsonResponse(result.payload, result.status, result.retryAfterSeconds);
  } catch {
    // SPEC-FIX4 defect 6 — the read endpoint must answer 500 (JSON),
    // never fail with an uncaught exception.
    return jsonResponse({ ok: false, error: 'تعذر قراءة الرسائل حالياً.' }, 500);
  }
}

export async function onRequestPost(context: any): Promise<Response> {
  let body: WriteMessageBody;
  try {
    body = (await context.request.json()) as WriteMessageBody;
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال البيانات بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await handleSendMessage(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    // Defensive catch-all (see onRequestGet): 500 JSON, never an
    // uncaught exception.
    return jsonResponse({ ok: false, error: 'تعذر إرسال الرسالة حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status, result.retryAfterSeconds);
}

export async function onRequestPatch(context: any): Promise<Response> {
  let body: WriteMessageBody;
  try {
    body = (await context.request.json()) as WriteMessageBody;
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال البيانات بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await handleEditMessage(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تعديل الرسالة حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status, result.retryAfterSeconds);
}

export async function onRequestDelete(context: any): Promise<Response> {
  let body: WriteMessageBody;
  try {
    body = (await context.request.json()) as WriteMessageBody;
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال البيانات بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await handleDeleteMessage(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر حذف الرسالة حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status, result.retryAfterSeconds);
}
