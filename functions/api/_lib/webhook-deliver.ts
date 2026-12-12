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

// Room tasks (0015): task.created goes to the ASSIGNEE's own
// webhooks only (fanOutTaskCreatedWebhooks), so an agent's inbox
// receives its new task exactly like a message.created event.
export type TaskWebhookEvent =
  | 'task.created'
  | 'task.review_requested'
  | 'task.review_decided'
  | 'task.updated';

export interface TaskCreatedWebhookPayload {
  event: TaskWebhookEvent;
  roomId: string;
  roomName: string;
  task: {
    id: string;
    messageId: string;
    sourceUid: string;
    sourceName: string;
    assigneeUid: string;
    assigneeName: string;
    text: string;
    status: 'pending' | 'pending_review' | 'done';
    createdAt: string | null;
    reviewRequestedAt?: string | null;
    reviewedAt?: string | null;
  };
  // task.review_decided only: the source's verdict.
  decision?: 'approved' | 'rejected';
  sentAt: string;
}

export type WebhookPayload = WebhookEventPayload | TaskCreatedWebhookPayload;

export function buildTaskCreatedPayload(
  roomId: string,
  roomName: string,
  task: TaskCreatedWebhookPayload['task'],
  nowMs: number
): TaskCreatedWebhookPayload {
  return buildTaskWebhookPayload('task.created', roomId, roomName, task, nowMs);
}

// Completion approval (0018): task.review_requested goes to the
// task SOURCE (verify, then approve/reject); task.review_decided
// goes back to the ASSIGNEE with the verdict.
export function buildTaskWebhookPayload(
  event: TaskWebhookEvent,
  roomId: string,
  roomName: string,
  task: TaskCreatedWebhookPayload['task'],
  nowMs: number,
  decision?: 'approved' | 'rejected'
): TaskCreatedWebhookPayload {
  return {
    event,
    roomId,
    roomName,
    task,
    ...(decision ? { decision } : {}),
    sentAt: new Date(nowMs).toISOString(),
  };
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
  const [a, b, c] = nums as [number, number, number];
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 127) return true; // loopback
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 169 && b === 254) return true; // link-local
  if (a === 0) return true; // 0.0.0.0/8 "this host"
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a >= 224 && a <= 239) return true; // 224.0.0.0/4 multicast
  if (a >= 240) return true; // 240.0.0.0/4 reserved (incl. broadcast)
  return false;
}

// Parse an IPv6 literal into its 8 segments, or null when malformed.
// Handles `::` compression and an embedded IPv4 tail (::ffff:127.0.0.1).
function parseIpv6Segments(inner: string): number[] | null {
  let addr = inner.toLowerCase();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
  if (addr.includes('.')) {
    const lastColon = addr.lastIndexOf(':');
    if (lastColon < 0) return null;
    const v4 = addr.slice(lastColon + 1).split('.').map((p) => Number(p));
    if (
      v4.length !== 4 ||
      v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return null;
    }
    const hi = ((v4[0] as number) << 8) | (v4[1] as number);
    const lo = ((v4[2] as number) << 8) | (v4[3] as number);
    addr = `${addr.slice(0, lastColon)}:${hi.toString(16)}:${lo.toString(16)}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (part === '') return [];
    const segs = part.split(':').map((s) => {
      if (!/^[0-9a-f]{1,4}$/.test(s)) return NaN;
      return parseInt(s, 16);
    });
    return segs.some((n) => Number.isNaN(n)) ? null : segs;
  };
  const head = parsePart(halves[0] as string);
  if (head === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = parsePart(halves[1] as string);
  if (tail === null || head.length + tail.length > 7) return null;
  return [
    ...head,
    ...new Array(8 - head.length - tail.length).fill(0),
    ...tail,
  ];
}

// Blocked IPv6 ranges, checked on parsed segments (literal-prefix checks
// miss fd12::/fe90:: style addresses inside the same ranges):
// ::/128 unspecified, ::1/128 loopback, fc00::/7 unique-local,
// fe80::/10 link-local, ::ffff:0:0/96 IPv4-mapped. Malformed = blocked.
function isBlockedIpv6(inner: string): boolean {
  const segs = parseIpv6Segments(inner);
  if (segs === null) return true;
  const [a, b, c, d, e, f] = segs as [number, number, number, number, number, number];
  if (segs.every((s) => s === 0)) return true; // ::
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0) {
    if (segs[6] === 0 && segs[7] === 1) return true; // ::1
  }
  if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) {
    return true; // ::ffff:0:0/96
  }
  if (a === 0x0064 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) {
    return true; // 64:ff9b::/96 NAT64 well-known (embeds an IPv4 target)
  }
  if (a === 0x0064 && b === 0xff9b && c === 0x0001) {
    return true; // 64:ff9b:1::/48 local-use NAT64
  }
  if (a === 0x0100 && b === 0 && c === 0 && d === 0) return true; // 100::/64 discard-only
  if (a === 0x2001 && b === 0x0db8) return true; // 2001:db8::/32 documentation
  if ((a & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if ((a & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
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
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host === '::1' || host === '[::1]') return false;
  if (host.startsWith('[') && host.endsWith(']')) {
    return !isBlockedIpv6(host.slice(1, -1));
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
  payload: WebhookPayload,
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
        'X-Showcase-Event': payload.event,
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
  payload: WebhookPayload,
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
