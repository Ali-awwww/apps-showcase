// SPEC-D1-1.0.0 §6.3 — thin Pages route wrapper; the pure logic
// lives in _lib/auth-api.ts so tests drive it directly (same pattern as
// room-messages.ts / inbox/[inboxId].ts).

import { resolveUsername } from '../_lib/auth-api.ts';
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

export async function onRequestGet(context: any): Promise<Response> {
  let result;
  try {
    const url = new URL(context.request.url);
    // S7: pass the caller IP for the per-caller rate limit
    // (cf-connecting-ip on Pages, else the first x-forwarded-for).
    const headers = context?.request?.headers;
    const callerIp =
      headers?.get('cf-connecting-ip')?.trim() ||
      headers?.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      undefined;
    result = await resolveUsername(context?.env, url.searchParams.get('username'), {
      kv: resolveKv(context?.env),
      callerIp,
    });
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر التحقق من اسم المستخدم حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
