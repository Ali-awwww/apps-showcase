// Webhook creation limits, shared by POST /api/webhooks (the account
// owner creates their own) and the agent-management webhook create
// (a room creator creates for an «وكيل AI» account): a per-account
// cap on live webhooks plus a fixed-window hourly creation rate
// limit in the same D1-backed KV store the other limiters use
// (room-media uploads). Without these, one account could register
// unbounded webhooks and every room message would fan out to all of
// them.
import { releaseKvCounter, reserveKvCounter } from './kv-d1.ts';
import { sha256Hex } from './notify-guard.ts';

export const MAX_WEBHOOKS_PER_ACCOUNT = 10;
export const WEBHOOK_CREATE_LIMIT_PER_HOUR = 10;
const CREATE_WINDOW_MS = 60 * 60 * 1000;

export type WebhookCreationGate =
  | { ok: true; release: () => Promise<void> }
  | {
      ok: false;
      status: number;
      error: string;
      code: string;
      retryAfterSeconds?: number;
    };

// Check the cap first (a refused-at-cap attempt must not consume
// rate budget), then reserve one hourly creation slot BEFORE the
// webhook is created. The caller must invoke release() if creation
// then fails, so a failed create does not burn the hour's budget.
// The cap check is list-then-create (same soft trade-off as the
// bot-token cap in agent-management): two parallel creates at 9
// could both land. The rate reservation is atomic on the D1 store.
// Fail-open on a missing/erroring rate store, like every other
// limiter here — a store outage must not brick webhook creation;
// the cap (a store read) still applies.
export async function checkWebhookCreationLimits(
  store: any,
  kv: any,
  ownerUid: string,
  nowMs: number
): Promise<WebhookCreationGate> {
  const existing = await store.listUserWebhooks(ownerUid);
  if (existing.length >= MAX_WEBHOOKS_PER_ACCOUNT) {
    return {
      ok: false,
      status: 409,
      error: `وصل هذا الحساب إلى الحد الأقصى (${MAX_WEBHOOKS_PER_ACCOUNT} ويبهوكات). احذف ويبهوكاً قديماً أولاً.`,
      code: 'webhook-limit',
    };
  }
  const bucket = Math.floor(nowMs / CREATE_WINDOW_MS);
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil(((bucket + 1) * CREATE_WINDOW_MS - nowMs) / 1000)
  );
  let key: string | null = null;
  try {
    key = `webhook-creates:${await sha256Hex(`uid:${ownerUid}`)}:${bucket}`;
    const reserved = await reserveKvCounter(
      kv,
      key,
      WEBHOOK_CREATE_LIMIT_PER_HOUR,
      retryAfterSeconds
    );
    if (reserved === null) {
      return {
        ok: false,
        status: 429,
        error: `أنشأت ويبهوكات كثيرة في وقت قصير (الحد ${WEBHOOK_CREATE_LIMIT_PER_HOUR} في الساعة) — انتظر قليلاً ثم أعد المحاولة.`,
        code: 'webhook-rate-limit',
        retryAfterSeconds,
      };
    }
  } catch {
    // No rate store / store error: fail open (see header).
    return { ok: true, release: async () => {} };
  }
  const reservedKey = key;
  return {
    ok: true,
    release: async () => {
      try {
        await releaseKvCounter(kv, reservedKey);
      } catch {
        // Refund is best-effort; the slot frees itself at window end.
      }
    },
  };
}
