// Create agent account (room creator only) — thin Pages wrapper;
// logic in _lib/agent-management.ts createAgentAccount.
import { createAgentAccount } from '../../_lib/agent-management.ts';
import { resolveKv } from '../../_lib/kv-d1.ts';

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

export async function onRequestPost(context: any): Promise<Response> {
  let body: Record<string, unknown> | null = null;
  try {
    body = (await context.request.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (!body) return jsonResponse({ ok: false, error: 'يرجى إرسال البيانات بشكل صحيح.' }, 400);
  try {
    const result = await createAgentAccount(
      context?.env,
      context?.params?.id ?? '',
      body,
      context?.request?.headers?.get('authorization') ?? null,
      { kv: resolveKv(context?.env) }
    );
    return jsonResponse(result.payload, result.status, result.retryAfterSeconds);
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر إنشاء حساب الوكيل حالياً.' }, 500);
  }
}
