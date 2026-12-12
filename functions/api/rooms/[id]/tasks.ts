// Room tasks (0015) — thin Pages route wrapper; the pure logic
// lives in _lib/room-tasks.ts so tests drive it directly (same
// pattern as reports.ts). GET: my tasks (+ full list for the
// creator and the task source). ID token or room-scoped bot token.
import { handleListRoomTasks } from '../../_lib/room-tasks.ts';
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

export async function onRequestGet(context: any): Promise<Response> {
  let result;
  try {
    result = await handleListRoomTasks(
      context?.env,
      context?.params?.id ?? '',
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تحميل المهام حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
