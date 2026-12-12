// POST /api/room-media — same-domain upload proxy (see _lib/room-media.ts).
import { handleRoomMediaUpload } from './_lib/room-media.ts';

function jsonResponse(
  payload: unknown,
  status = 200,
  retryAfterSeconds?: number
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': 'https://apps-showcase.pages.dev',
      ...(retryAfterSeconds
        ? { 'Retry-After': String(retryAfterSeconds) }
        : {}),
    },
  });
}

export async function onRequestPost(context: any): Promise<Response> {
  let formData: FormData;
  try {
    formData = await context.request.formData();
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال البيانات بشكل صحيح.' }, 400);
  }
  try {
    const result = await handleRoomMediaUpload(context?.env, {
      authHeader: context?.request?.headers?.get('authorization'),
      formData,
    });
    return jsonResponse(result.payload, result.status, result.retryAfterSeconds);
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر رفع الملف حالياً. يرجى المحاولة مرة أخرى.' }, 500);
  }
}
