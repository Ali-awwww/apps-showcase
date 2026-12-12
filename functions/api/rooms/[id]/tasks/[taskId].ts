// Room tasks (0015) — thin Pages route wrapper; the pure logic
// lives in _lib/room-tasks.ts. PATCH { status: 'done'|'pending' }:
// only the assignee toggles (ID token or room-scoped bot token, so
// an AI assignee marks its task done via API).
import { handleToggleRoomTask } from '../../../_lib/room-tasks.ts';
import { resolveKv } from '../../../_lib/kv-d1.ts';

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

export async function onRequestPatch(context: any): Promise<Response> {
  let body: Record<string, unknown> | null;
  try {
    body = (await context.request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال البيانات بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await handleToggleRoomTask(
      context?.env,
      context?.params?.id ?? '',
      context?.params?.taskId ?? '',
      body,
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تحديث المهمة حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
