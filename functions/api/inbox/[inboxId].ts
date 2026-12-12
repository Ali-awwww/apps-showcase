// SPEC-INBOX-1.0.0 §2.2 — POST /api/inbox/<inboxId> (receive a webhook
// delivery) + GET /api/inbox/<inboxId> (read new events). Thin route
// wrappers; the pure logic lives in _lib/inbox.ts so tests drive it
// directly (same pattern as webhooks.ts / room-messages.ts).
import { handleInboxRead, handleInboxReceive } from '../_lib/inbox.ts';
import { resolveKv } from '../_lib/kv-d1.ts';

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

export async function onRequestPost(context: any): Promise<Response> {
  const inboxId = context?.params?.inboxId ?? '';
  let rawBody: string;
  try {
    // Raw text, not .json(): the HMAC is verified over the exact bytes
    // the sender signed.
    rawBody = await context.request.text();
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر قراءة نص الرسالة.' }, 400);
  }
  let result;
  try {
    result = await handleInboxReceive(
      context?.env,
      inboxId,
      rawBody,
      context?.request?.headers?.get('x-showcase-signature'),
      context?.request?.headers?.get('x-showcase-event'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    // Defensive catch-all (see room-messages.ts): 500, never an
    // uncaught exception.
    return jsonResponse({ ok: false, error: 'تعذر استقبال الرسالة حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}

export async function onRequestGet(context: any): Promise<Response> {
  const inboxId = context?.params?.inboxId ?? '';
  let result;
  try {
    // Deliberately no url.searchParams read here: a ?key= query param
    // must never authenticate (§2.5). Only the X-Inbox-Key header —
    // or, since the 2026-12-10 scope addition, Authorization: Bearer
    // <chat_ token> (the handler decides precedence).
    result = await handleInboxRead(
      context?.env,
      inboxId,
      context?.request?.headers?.get('x-inbox-key'),
      { kv: resolveKv(context?.env) },
      context?.request?.headers?.get('authorization')
    );
  } catch {
    // Defensive catch-all (see room-messages.ts): 500, never an
    // uncaught exception.
    return jsonResponse({ ok: false, error: 'تعذر قراءة الصندوق حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
