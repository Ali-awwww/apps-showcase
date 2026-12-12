import { resolveKv } from './_lib/kv-d1.ts';
// POST /api/chat-session — delete one server-side chat session
// (cycle 7: «محادثة جديدة» used to clear localStorage only, leaving the
// 24h KV session behind; the next visit with the same id would have
// resumed a conversation the visitor thought was gone).
//
// Body: { sessionId }. Deletes `chat-session:<id>` from VISITS_KV and
// answers { ok: true }. The client ALSO rotates to a fresh session id
// when starting a new conversation, so a failed delete can never leak
// old turns into the new thread — the old KV entry then just expires on
// its own after 24h. Deliberately separate from functions/api/chat.ts:
// that handler requires GEMINI_API_KEY before doing anything, and
// clearing a session must work even when the model is down.
//
// No quota, no model call, no new secret. The session id is validated
// with the same format check as chat.ts, so a crafted id cannot delete
// anything outside the `chat-session:` prefix.

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': 'https://apps-showcase.pages.dev',
    },
  });
}

function isValidSessionId(value: string): boolean {
  return /^[A-Za-z0-9-]{8,64}$/.test(value);
}

// Pure part, exported for tests: delete the KV entry for one session.
// Returns true when the entry was deleted, false when there was nothing
// to delete (bad id, no KV binding, or a KV that cannot delete).
export async function clearChatSession(
  kv: any,
  sessionId: string
): Promise<boolean> {
  try {
    if (!isValidSessionId(sessionId)) {
      return false;
    }
    if (!kv || typeof kv.delete !== 'function') {
      return false;
    }
    await kv.delete(`chat-session:${sessionId}`);
    return true;
  } catch (err) {
    console.warn('[Chat Session] Clear failed:', err);
    return false;
  }
}

export async function onRequestPost(context: any): Promise<Response> {
  let body: { sessionId?: unknown };
  try {
    body = (await context.request.json()) as { sessionId?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال معرّف الجلسة بشكل صحيح.' }, 400);
  }

  const sessionId =
    typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
  if (!isValidSessionId(sessionId)) {
    return jsonResponse({ ok: false, error: 'معرّف الجلسة غير صالح.' }, 400);
  }

  const kv = resolveKv(context?.env);
  if (!kv || typeof kv.delete !== 'function') {
    return jsonResponse(
      { ok: false, error: 'خدمة الجلسات غير متاحة حالياً.' },
      503
    );
  }

  const cleared = await clearChatSession(kv, sessionId);
  return jsonResponse({ ok: cleared }, 200);
}
