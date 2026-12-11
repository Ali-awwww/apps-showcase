// ITEM9 — security headers: what is missing live must be added, and only that.
// RED-first: the API middleware does not exist yet and public/_headers has
// no Permissions-Policy line, so these tests fail until the fix lands.
//
// Live evidence (2026-12-11 ~18:58 GMT, GET with a browser UA):
// - GET / : HSTS + CSP + Referrer-Policy + nosniff + X-Frame-Options DENY
//   present; Permissions-Policy ABSENT.
// - GET /api/latest (JSON, source:"live"): only nosniff present; HSTS,
//   X-Frame-Options, Referrer-Policy, Permissions-Policy ALL ABSENT.
// Cloudflare docs (via Context7): _headers custom headers are NOT applied
// to Pages Functions responses — they must be set in Functions code.
// Hence: one middleware for /api/* + one line in public/_headers.
// CSP is deliberately NOT added to JSON API responses: CSP is enforced on
// documents, a fetch JSON response has no document context.
import { readFileSync } from 'node:fs';
import { onRequest } from '../functions/api/_middleware';

export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()';

function fakeContext(nextResponse: Response): any {
  return {
    request: new Request('https://apps-showcase.pages.dev/api/latest'),
    env: {},
    params: {},
    data: {},
    next: async () => nextResponse,
  };
}

function bareApiResponse(): Response {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

describe('ITEM9 — API middleware adds the headers missing live', () => {
  test('adds HSTS, X-Frame-Options, Referrer-Policy, Permissions-Policy', async () => {
    const res = await onRequest(fakeContext(bareApiResponse()));
    expect(res.headers.get('Strict-Transport-Security')).toBe(
      'max-age=31536000; includeSubDomains'
    );
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Referrer-Policy')).toBe(
      'strict-origin-when-cross-origin'
    );
    expect(res.headers.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY);
  });

  test('preserves body, status, and pre-existing headers', async () => {
    const res = await onRequest(fakeContext(bareApiResponse()));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(
      'application/json; charset=utf-8'
    );
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await res.text()).toBe(JSON.stringify({ ok: true }));
  });

  test('does not clobber a header the route already set', async () => {
    const inner = new Response('{}', {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    });
    const res = await onRequest(fakeContext(inner));
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
  });
});

describe('ITEM9 — public/_headers carries Permissions-Policy', () => {
  test('_headers /* block sets Permissions-Policy with the same value', () => {
    const headers = readFileSync(
      new URL('../public/_headers', import.meta.url),
      'utf8'
    );
    expect(headers).toContain(`Permissions-Policy: ${PERMISSIONS_POLICY}`);
  });

  test('_headers keeps the five existing static headers', () => {
    const headers = readFileSync(
      new URL('../public/_headers', import.meta.url),
      'utf8'
    );
    expect(headers).toContain('X-Frame-Options: DENY');
    expect(headers).toContain('X-Content-Type-Options: nosniff');
    expect(headers).toContain(
      'Referrer-Policy: strict-origin-when-cross-origin'
    );
    expect(headers).toContain(
      'Strict-Transport-Security: max-age=31536000; includeSubDomains'
    );
    expect(headers).toContain("Content-Security-Policy: default-src 'self'");
    expect(headers).toContain("frame-ancestors 'none'");
  });
});
