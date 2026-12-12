// SPEC-D1-1.0.0 §6.3 — thin Pages route wrapper; the pure logic
// lives in _lib/dev-api.ts so tests drive it directly (same pattern as
// room-messages.ts / inbox/[inboxId].ts).

import { getDevDashboard } from '../_lib/dev-api.ts';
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
    // S3 (spec §6.3): per-section limit/cursor pagination via the
    // query string (?users_limit=&users_cursor=&rooms_limit=...
    // &logs_limit=&logs_cursor=...).
    const query: Record<string, string> = {};
    try {
      const url = new URL(context?.request?.url ?? 'http://localhost/');
      for (const [k, v] of url.searchParams.entries()) query[k] = v;
    } catch {
      // No usable URL — fall back to the dashboard defaults.
    }
    result = await getDevDashboard(context?.env, authHeader(context), {
      kv: resolveKv(context?.env),
    }, query);
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تحميل لوحة المطوّر حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
