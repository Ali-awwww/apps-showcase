// SPEC-CHATAPI-1.0.0 §9 F2 — GET /api/room-messages (thin handler; the
// core lives in _lib/room-messages.ts so tests can drive it directly).
import { fetchRoomMessagesPage } from './_lib/room-messages.ts';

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
      },
      context?.request?.headers?.get('authorization'),
      { kv: context?.env?.VISITS_KV }
    );
    return jsonResponse(result.payload, result.status, result.retryAfterSeconds);
  } catch {
    // SPEC-FIX4 defect 6 — the read endpoint must answer 500 (JSON),
    // never fail with an uncaught exception.
    return jsonResponse({ ok: false, error: 'تعذر قراءة الرسائل حالياً.' }, 500);
  }
}
