// SPEC-D1-1.0.0 §6.3 — thin Pages route wrapper; the pure logic
// lives in _lib/rooms-api.ts so tests drive it directly (same pattern as
// room-messages.ts / inbox/[inboxId].ts).

import { createRoom, listRooms } from './_lib/rooms-api.ts';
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
    const limitRaw = url.searchParams.get('limit');
    result = await listRooms(
      context?.env,
      url.searchParams.get('q'),
      limitRaw !== null ? Number(limitRaw) : undefined,
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تحميل الغرف حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}

export async function onRequestPost(context: any): Promise<Response> {
  const body = await readJsonBody(context);
  let result;
  try {
        if (!body) return jsonResponse({ ok: false, error: 'يرجى إرسال بيانات الغرفة بشكل صحيح.' }, 400);
    result = await createRoom(context?.env, body, authHeader(context), {
      kv: resolveKv(context?.env),
    });
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر إنشاء الغرفة حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
