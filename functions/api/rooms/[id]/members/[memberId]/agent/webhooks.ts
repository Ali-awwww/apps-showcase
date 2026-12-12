// Agent management — thin Pages route wrapper; logic + guard live in
// _lib/agent-management.ts (creator-only, target declared 'ai' only).
import { createAgentWebhook, deleteAgentWebhook } from '../../../../../_lib/agent-management.ts';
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

async function readJsonBody(context: any): Promise<Record<string, unknown> | null> {
  try {
    return (await context.request.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function onRequestPost(context: any): Promise<Response> {
  const body = await readJsonBody(context);
  if (!body) return jsonResponse({ ok: false, error: 'يرجى إرسال البيانات بشكل صحيح.' }, 400);
  let result;
  try {
    result = await createAgentWebhook(
      context?.env,
      context?.params?.id ?? '',
      context?.params?.memberId ?? '',
      body,
      authHeader(context),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر إنشاء الويبهوك حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}

export async function onRequestDelete(context: any): Promise<Response> {
  const body = await readJsonBody(context);
  if (!body) return jsonResponse({ ok: false, error: 'يرجى إرسال البيانات بشكل صحيح.' }, 400);
  let result;
  try {
    result = await deleteAgentWebhook(
      context?.env,
      context?.params?.id ?? '',
      context?.params?.memberId ?? '',
      body,
      authHeader(context),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر حذف الويبهوك حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
