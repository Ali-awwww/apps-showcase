// SPEC-D1-1.0.0 S10 addition (deviation D-S10-1) — thin Pages route
// wrapper; the pure logic lives in _lib/rooms-api.ts so tests drive it
// directly (same pattern as room-messages.ts / inbox/[inboxId].ts).
import { verifyRoomCode } from '../../_lib/rooms-api.ts';
import { resolveKv } from '../../_lib/kv-d1.ts';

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
  let body: Record<string, unknown> | null = null;
  try {
    body = (await context.request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, error: 'الرمز غير صحيح' }, 400);
  }
  let result;
  try {
    result = await verifyRoomCode(
      context?.env,
      context?.params?.id ?? '',
      body,
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر التحقق من الرمز حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
