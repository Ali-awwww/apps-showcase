// Developer-only global daily message limit + exempt accounts —
// thin Pages route wrapper; logic in _lib/dev-api.ts (same pattern
// as dev/reports.ts).
import { getDevMessageLimit, updateDevMessageLimit } from '../_lib/dev-api.ts';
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

export async function onRequestGet(context: any): Promise<Response> {
  try {
    const result = await getDevMessageLimit(
      context?.env,
      context?.request?.headers?.get('authorization') ?? null,
      { kv: resolveKv(context?.env) }
    );
    return jsonResponse(result.payload, result.status);
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تحميل حد الإرسال حالياً.' }, 500);
  }
}

export async function onRequestPatch(context: any): Promise<Response> {
  try {
    let body: Record<string, unknown> | null = null;
    try {
      body = await context.request.json();
    } catch {
      body = null;
    }
    const result = await updateDevMessageLimit(
      context?.env,
      body,
      context?.request?.headers?.get('authorization') ?? null,
      { kv: resolveKv(context?.env) }
    );
    return jsonResponse(result.payload, result.status);
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر حفظ حد الإرسال حالياً.' }, 500);
  }
}
