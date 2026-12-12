// SPEC-PUSHFIX-1.0.0 — which endpoints may receive Web Push POSTs.
// A subscription endpoint is a URL the SERVER posts to on every room
// message, so accepting arbitrary https URLs turns one account into
// a request amplifier against any host. Only the real browser push
// services are allowed: Chrome/FCM, Firefox autopush, Safari, and
// Edge/WNS. Matching is on the full hostname — a loose endsWith would
// accept fcm.googleapis.com.evil.com.
export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;

const ALLOWED_PUSH_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
]);

// Edge/WNS endpoints live on per-region subdomains
// (wns2-db5p.notify.windows.com); the bare domain is not an endpoint.
const ALLOWED_PUSH_HOST_SUFFIX = '.notify.windows.com';

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  // No embedded credentials, no non-default port: real push services
  // use plain https on 443, and both shapes only serve spoofing.
  if (url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  if (ALLOWED_PUSH_HOSTS.has(host)) return true;
  return host.length > ALLOWED_PUSH_HOST_SUFFIX.length && host.endsWith(ALLOWED_PUSH_HOST_SUFFIX);
}
