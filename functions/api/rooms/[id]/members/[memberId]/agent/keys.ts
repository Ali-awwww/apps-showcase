// Agent management — thin Pages route wrapper; logic + guard live in
// _lib/agent-management.ts (creator-only, target declared 'ai' only).
import { listAgentKeys } from '../../../../../_lib/agent-management.ts';
import { resolveKv } from '../../../../../_lib/kv-d1.ts';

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

function authHeader(context: any): string | null {
  return context?.request?.headers?.get('authorization') ?? null;
}

export async function onRequestGet(context: any): Promise<Response> {
  let result;
  try {
    result = await listAgentKeys(
      context?.env,
      context?.params?.id ?? '',
      context?.params?.memberId ?? '',
      authHeader(context),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تحميل مفاتيح الوكيل حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
