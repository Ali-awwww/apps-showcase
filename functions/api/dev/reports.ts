// Developer-only list of every room report — thin Pages route
// wrapper; the pure logic lives in _lib/dev-api.ts so tests drive it
// directly (same pattern as dev/dashboard.ts).
import { getDevReports } from '../_lib/dev-api.ts';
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
  let result;
  try {
    const query: Record<string, string> = {};
    try {
      const url = new URL(context?.request?.url ?? 'http://localhost/');
      for (const [k, v] of url.searchParams.entries()) query[k] = v;
    } catch {
      // No usable URL — fall back to the defaults.
    }
    result = await getDevReports(
      context?.env,
      context?.request?.headers?.get('authorization') ?? null,
      { kv: resolveKv(context?.env) },
      query
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تحميل البلاغات حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
