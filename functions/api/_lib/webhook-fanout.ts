// SPEC-CHATAPI-1.0.0 §9 F4 + §3.2 (M7) — webhook fan-out, run by
// /api/notify after a message is written. Recipients come from
// Firestore only (never from the client): every approved member's
// enabled + active webhooks scoped to this room, INCLUDING the
// sender's own (SPEC-FIX3 §4.1 amendment — a webhook is a room
// event-feed subscription the owner explicitly registered, not a push
// notification; sender-exclusion made the feature fail its own purpose
// in the live test, where the owner was the sender and the only
// member, so zero targets were collected. A webhook POST cannot itself
// post messages, so including the sender cannot loop). Delivery is
// deduped per (messageId, webhookId) in KV, retried 3 times, and
// auto-pauses the webhook after 5 consecutive failures.
// FCM is NOT sent here — SPEC-NOTIF builds it later (see notify.ts).
import {
  firestoreRestGetDoc,
  firestoreRestList,
  firestoreRestPatch,
  type FirestoreRestDeps,
} from './firestore-rest.ts';
import {
  buildWebhookPayload,
  deliverWebhookWithRetries,
  MAX_CONSECUTIVE_WEBHOOK_FAILURES,
  type WebhookEventPayload,
} from './webhook-deliver.ts';

export interface FanOutDeps {
  // Fetch used for the webhook POSTs (separate from the Firestore REST
  // fetch, so tests can fake each side independently).
  deliverFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  nowMs?: number;
}

export interface FanOutResult {
  attempted: number;
  delivered: number;
  failed: number;
  paused: string[];
}

interface WebhookTarget {
  webhookId: string;
  ownerUid: string;
  url: string;
  secret: string;
  consecutiveFailures: number;
}

// Shared per-webhook gate: enabled + active + scoped to this room,
// with a resolvable secret. Returns the delivery target or null.
async function webhookToTarget(
  rest: FirestoreRestDeps,
  hook: { id: string; data: Record<string, unknown> },
  ownerUid: string,
  roomId: string
): Promise<WebhookTarget | null> {
  const data = hook.data;
  if (data.enabled === false) return null;
  if (data.status === 'paused') return null;
  const rooms = Array.isArray(data.rooms) ? data.rooms : [];
  if (!rooms.includes(roomId)) return null;
  const url = typeof data.url === 'string' ? data.url : '';
  if (!url) return null;
  const secretDoc = await firestoreRestGetDoc(rest, `webhookSecrets/${hook.id}`);
  const secret =
    secretDoc && typeof secretDoc.data.secret === 'string'
      ? (secretDoc.data.secret as string)
      : null;
  if (!secret) return null;
  return {
    webhookId: hook.id,
    ownerUid,
    url,
    secret,
    consecutiveFailures:
      typeof data.consecutiveFailures === 'number' ? data.consecutiveFailures : 0,
  };
}

async function collectTargets(
  rest: FirestoreRestDeps,
  roomId: string,
  senderUid: string
): Promise<WebhookTarget[]> {
  const targets: WebhookTarget[] = [];
  const seen = new Set<string>();
  const add = (target: WebhookTarget | null) => {
    if (target && !seen.has(target.webhookId)) {
      seen.add(target.webhookId);
      targets.push(target);
    }
  };
  const members = await firestoreRestList(rest, `rooms/${roomId}/members`);
  for (const member of members) {
    if (member.data.status !== 'approved') continue;
    const uid = typeof member.data.userId === 'string' ? member.data.userId : null;
    if (!uid) continue;
    const webhooks = await firestoreRestList(rest, `users/${uid}/webhooks`);
    for (const hook of webhooks) {
      add(await webhookToTarget(rest, hook, uid, roomId));
    }
  }
  // SPEC-FIX3 defect 5: the member scan above can only reach webhook
  // owners whose member doc carries userId. A sender whose doc has no
  // userId (defect-4 shape) would still get zero targets — but the
  // sender IS known by uid here, and /api/notify already verified
  // their approved membership before calling fan-out, so list their
  // own webhooks directly. Dedupe by webhookId keeps a sender who IS
  // reachable by the scan at exactly one delivery.
  const senderHooks = await firestoreRestList(rest, `users/${senderUid}/webhooks`);
  for (const hook of senderHooks) {
    add(await webhookToTarget(rest, hook, senderUid, roomId));
  }
  return targets;
}

export async function fanOutMessageWebhooks(
  rest: FirestoreRestDeps,
  kv: any,
  roomId: string,
  roomName: string,
  message: {
    id: string;
    senderName: string;
    senderUid: string;
    text?: string;
    ts?: Date | null;
    mentions?: string[];
    // SPEC-WRITEAPI §8.4 — passed into the payload (top-level viaApi),
    // only when true. No change to target collection or dedupe.
    viaApi?: boolean;
  },
  deps: FanOutDeps = {}
): Promise<FanOutResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const payload: WebhookEventPayload = buildWebhookPayload(
    roomId,
    roomName,
    message,
    nowMs
  );
  const targets = await collectTargets(rest, roomId, message.senderUid);
  const result: FanOutResult = { attempted: 0, delivered: 0, failed: 0, paused: [] };
  for (const target of targets) {
    const dedupeKey = `webhook:${message.id}:${target.webhookId}`;
    try {
      if (kv && typeof kv.get === 'function') {
        if (await kv.get(dedupeKey)) continue;
      }
    } catch {
      // A broken KV read never blocks delivery.
    }
    result.attempted++;
    const delivery = await deliverWebhookWithRetries(
      target.url,
      payload,
      target.secret,
      { fetchImpl: deps.deliverFetch, sleep: deps.sleep }
    );
    try {
      if (kv && typeof kv.put === 'function') {
        await kv.put(dedupeKey, '1', { expirationTtl: 24 * 60 * 60 });
      }
    } catch {
      // Best effort.
    }
    const webhookPath = `users/${target.ownerUid}/webhooks/${target.webhookId}`;
    if (delivery.delivered) {
      result.delivered++;
      await firestoreRestPatch(rest, webhookPath, {
        consecutiveFailures: 0,
        lastDeliveredAt: new Date(nowMs),
      });
    } else {
      result.failed++;
      const failures = target.consecutiveFailures + 1;
      const patch: Record<string, unknown> = { consecutiveFailures: failures };
      if (failures >= MAX_CONSECUTIVE_WEBHOOK_FAILURES) {
        patch.status = 'paused';
        result.paused.push(target.webhookId);
      }
      await firestoreRestPatch(rest, webhookPath, patch);
    }
  }
  return result;
}
