// SPEC-DEVTOKENS-1.0.0 §3 — /api/dev/bot-tokens: the developer-only
// endpoint for bot tokens issued on behalf of another user. Thin
// handlers over functions/api/_lib/dev-bot-tokens.ts, following the
// bot-tokens.ts pattern (JSON body parse + defensive catch-all 500).
// No new Firestore collection, no new KV key, no new kill-switch.
import {
  createDevBotToken,
  listDevBotTokens,
  revokeDevBotToken,
} from '../_lib/dev-bot-tokens.ts';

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

export async function onRequestPost(context: any): Promise<Response> {
  let body: { username?: unknown; name?: unknown; rooms?: unknown };
  try {
    body = (await context.request.json()) as {
      username?: unknown;
      name?: unknown;
      rooms?: unknown;
    };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال بيانات الرمز بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await createDevBotToken(
      context?.env,
      body,
      context?.request?.headers?.get('authorization')
    );
  } catch {
    // REVIEW-FIX4 N1 — defensive catch-all (see bot-tokens.ts).
    return jsonResponse({ ok: false, error: 'تعذر إنشاء الرمز حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}

export async function onRequestGet(context: any): Promise<Response> {
  const url = new URL(context.request.url);
  const username = url.searchParams.get('username');
  let result;
  try {
    result = await listDevBotTokens(
      context?.env,
      username,
      context?.request?.headers?.get('authorization')
    );
  } catch {
    // Defensive catch-all (see onRequestPost): 500 JSON, never an
    // uncaught exception.
    return jsonResponse({ ok: false, error: 'تعذر تحميل الرموز حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}

export async function onRequestDelete(context: any): Promise<Response> {
  let body: { username?: unknown; tokenId?: unknown };
  try {
    body = (await context.request.json()) as {
      username?: unknown;
      tokenId?: unknown;
    };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال بيانات الإبطال بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await revokeDevBotToken(
      context?.env,
      body,
      context?.request?.headers?.get('authorization')
    );
  } catch {
    // REVIEW-FIX4 N1 — defensive catch-all (see bot-tokens.ts).
    return jsonResponse({ ok: false, error: 'تعذر إبطال الرمز حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
