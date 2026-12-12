// Member-type self-declaration via API — thin Pages route wrapper; the
// logic lives in _lib/rooms-api.ts (declareOwnMemberType: bot token in
// scope or Firebase ID token, own row only, no target parameter).

import { declareOwnMemberType } from '../../_lib/rooms-api.ts';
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

export async function onRequestPatch(context: any): Promise<Response> {
  const body = await readJsonBody(context);
  let result;
  try {
    if (!body) return jsonResponse({ ok: false, error: 'يرجى إرسال البيانات بشكل صحيح.' }, 400);
    result = await declareOwnMemberType(
      context?.env,
      context?.params?.id ?? '',
      body,
      authHeader(context),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر حفظ اختيارك حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
