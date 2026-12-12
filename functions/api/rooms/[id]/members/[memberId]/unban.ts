// SPEC-LAUNCH-ITEM2 §4 شريحة 2 — thin Pages route wrapper; the pure
// logic lives in _lib/rooms-api.ts so tests drive it directly (same
// pattern as members/[memberId]/remove.ts).
import { unbanRoomMember } from '../../../../_lib/rooms-api.ts';
import { resolveKv } from '../../../../_lib/kv-d1.ts';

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
  let result;
  try {
    result = await unbanRoomMember(
      context?.env,
      context?.params?.id ?? '',
      context?.params?.memberId ?? '',
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر إلغاء الحظر حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
