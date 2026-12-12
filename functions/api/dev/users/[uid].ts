// SPEC-DELUSER-1.0.0 §3.1 — thin Pages route wrapper; the pure logic
// lives in _lib/dev-api.ts so tests drive it directly (same pattern as
// dev/users/status.ts).

import { deleteDevUser } from '../../_lib/dev-api.ts';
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

export async function onRequestDelete(context: any): Promise<Response> {
  let result;
  try {
    result = await deleteDevUser(
      context?.env,
      context?.params?.uid ?? '',
      authHeader(context),
      {
        kv: resolveKv(context?.env),
      }
    );
  } catch {
    return jsonResponse(
      { ok: false, error: 'تعذر حذف الحساب حالياً.', code: 'internal' },
      500
    );
  }
  return jsonResponse(result.payload, result.status);
}
