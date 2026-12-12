// SPEC-CHATAPI-1.0.0 §9 F4 — webhook delivery: HMAC-SHA256 signing,
// SSRF-safe URL validation (HTTPS only, no localhost/private targets),
// 10s timeout, 3 attempts with backoff, auto-pause after 5 consecutive
// failures, KV dedupe (messageId + webhookId). No redirect following
// to another host (redirect: manual — a 3xx is a failure).
export interface WebhookEventPayload {
  event: 'message.created';
  roomId: string;
  roomName: string;
  message: {
    id: string;
    senderName: string;
    text: string;
    ts: string | null;
    mentions: string[];
    // Additive (voice messages): present only for media messages, so a
    // receiver can tell a voice note from text and fetch the audio.
    media?: {
      mediaType: string;
      mediaUrl?: string;
      mediaDurationSec?: number;
    };
  };
  sentAt: string;
  // SPEC-WRITEAPI §8.4 — provenance, top-level, only when true: a bot
  // message carries viaApi so receivers can skip auto-replying to it.
  viaApi?: true;
}

export function buildWebhookPayload(
  roomId: string,
  roomName: string,
  message: {
    id: string;
    senderName: string;
    text?: string;
    ts?: Date | null;
    mentions?: string[];
    viaApi?: boolean;
    mediaType?: string;
    mediaUrl?: string;
    mediaDurationSec?: number;
  },
  nowMs: number
): WebhookEventPayload {
  return {
    event: 'message.created',
    roomId,
    roomName,
    message: {
      id: message.id,
      senderName: message.senderName,
      text: message.text ?? '',
      ts: message.ts ? message.ts.toISOString() : null,
      mentions: Array.isArray(message.mentions) ? message.mentions : [],
      ...(typeof message.mediaType === 'string' && message.mediaType
        ? {
            media: {
              mediaType: message.mediaType,
              ...(typeof message.mediaUrl === 'string' && message.mediaUrl
                ? { mediaUrl: message.mediaUrl }
                : {}),
              ...(typeof message.mediaDurationSec === 'number'
                ? { mediaDurationSec: message.mediaDurationSec }
                : {}),
            },
          }
        : {}),
    },
    sentAt: new Date(nowMs).toISOString(),
    ...(message.viaApi === true ? { viaApi: true as const } : {}),
  };
}

export async function signWebhookPayload(
  secret: string,
  body: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(body)
  );
  const hex = [...new Uint8Array(signature)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `sha256=${hex}`;
}

export async function verifyWebhookSignature(
  secret: string,
  body: string,
  signature: string
): Promise<boolean> {
  const expected = await signWebhookPayload(secret, body);
  if (signature.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = nums as [number, number];
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 0) return true;
  return false;
}

// SSRF guard: HTTPS only; no localhost, no loopback/link-local/private
// addresses (literal IPs). Hostnames pass here — the fetch itself is
// same-origin-safe by construction (no credentials, POST only, 10s
// timeout, no redirect following); DNS-rebinding to a private address
// is a documented residual risk for v1.
export function isPublicHttpsWebhookUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host === '::1' || host === '[::1]') return false;
  if (host.startsWith('[') && host.endsWith(']')) {
    const inner = host.slice(1, -1).toLowerCase();
    if (
      inner === '::1' ||
      inner.startsWith('fe80:') ||
      inner.startsWith('fc00:') ||
      inner.startsWith('fd00:')
    ) {
      return false;
    }
    return true;
  }
  if (isPrivateIpv4(host)) return false;
  if (!host.includes('.')) return false;
  return true;
}

export interface DeliverOnceDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface DeliverOnceResult {
  ok: boolean;
  status: number;
}

export async function deliverWebhookOnce(
  url: string,
  payload: WebhookEventPayload,
  secret: string,
  deps: DeliverOnceDeps = {}
): Promise<DeliverOnceResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const body = JSON.stringify(payload);
  const signature = await signWebhookPayload(secret, body);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Showcase-Signature': signature,
        'X-Showcase-Event': 'message.created',
      },
      body,
      redirect: 'manual',
      signal: controller.signal,
    });
    return { ok: res.status >= 200 && res.status < 300, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

export interface DeliverWithRetriesDeps extends DeliverOnceDeps {
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

const RETRY_DELAYS_MS = [1000, 3000];

// 3 attempts with growing backoff, then the event is dropped (§9 F4).
export async function deliverWebhookWithRetries(
  url: string,
  payload: WebhookEventPayload,
  secret: string,
  deps: DeliverWithRetriesDeps = {}
): Promise<{ delivered: boolean; attempts: number; lastStatus: number }> {
  const maxAttempts = deps.maxAttempts ?? 3;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let lastStatus = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const result = await deliverWebhookOnce(url, payload, secret, deps);
    lastStatus = result.status;
    if (result.ok) return { delivered: true, attempts: attempt, lastStatus };
    if (attempt < maxAttempts) {
      await sleep(RETRY_DELAYS_MS[attempt - 1] ?? 5000);
    }
  }
  return { delivered: false, attempts: maxAttempts, lastStatus };
}

export const MAX_CONSECUTIVE_WEBHOOK_FAILURES = 5;
