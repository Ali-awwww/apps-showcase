// SPEC-LAUNCH-ITEM3 §4 — thin Pages route wrapper; the pure logic
// lives in _lib/account-api.ts so tests drive it directly (same pattern
// as dev/users/[uid].ts).

import { deleteOwnAccount } from './_lib/account-api.ts';
import { resolveKv } from './_lib/kv-d1.ts';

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
    result = await deleteOwnAccount(context?.env, authHeader(context), {
      kv: resolveKv(context?.env),
    });
  } catch {
    return jsonResponse(
      { ok: false, error: 'تعذر حذف الحساب حالياً.', code: 'internal' },
      500
    );
  }
  return jsonResponse(result.payload, result.status);
}
