// ITEM9 — security headers for every /api/* response (SPEC-LAUNCH-ITEM9.md).
//
// Live gap (2026-12-11): GET /api/latest carried only
// X-Content-Type-Options: nosniff — no HSTS, no X-Frame-Options, no
// Referrer-Policy, no Permissions-Policy. Cloudflare Pages does NOT apply
// public/_headers to Functions responses, so the headers must be set here.
// One middleware covers all /api/* routes (including nested ones such as
// /api/rooms/[id]/...) — no per-route edits.
//
// The middleware only FILLS gaps: a header a route already set is left
// alone. X-Content-Type-Options is not touched here — every route already
// sets nosniff itself. CSP is deliberately not added: it is enforced on
// documents, and a JSON fetch response has no document context.

const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // No feature in src/ or functions/ uses camera, microphone, geolocation,
  // payment, USB, or motion sensors. Features not listed stay at the
  // browser default (allowed) — clipboard in particular is NOT listed
  // because the app copies room codes and tokens with navigator.clipboard.
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()',
};

export async function onRequest(context: any): Promise<Response> {
  const response: Response = await context.next();
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!response.headers.has(name)) {
      response.headers.set(name, value);
    }
  }
  return response;
}
