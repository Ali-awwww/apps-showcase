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
import type { FirestoreRestDeps } from './firestore-rest.ts';
import { asStore, type ChatStore } from './chat-store.ts';
import {
  buildTaskWebhookPayload,
  buildWebhookPayload,
  deliverWebhookWithRetries,
  MAX_CONSECUTIVE_WEBHOOK_FAILURES,
  type TaskCreatedWebhookPayload,
  type TaskWebhookEvent,
  type WebhookEventPayload,
  type WebhookPayload,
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
  store: ChatStore,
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
  const secretDoc = await store.getWebhookSecret(hook.id);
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
  store: ChatStore,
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
  const members = await store.listRoomMembers(roomId);
  for (const member of members) {
    if (member.data.status !== 'approved') continue;
    const uid = typeof member.data.userId === 'string' ? member.data.userId : null;
    if (!uid) continue;
    const webhooks = await store.listUserWebhooks(uid);
    for (const hook of webhooks) {
      add(await webhookToTarget(store, hook, uid, roomId));
    }
  }
  // SPEC-FIX3 defect 5: the member scan above can only reach webhook
  // owners whose member doc carries userId. A sender whose doc has no
  // userId (defect-4 shape) would still get zero targets — but the
  // sender IS known by uid here, and /api/notify already verified
  // their approved membership before calling fan-out, so list their
  // own webhooks directly. Dedupe by webhookId keeps a sender who IS
  // reachable by the scan at exactly one delivery.
  const senderHooks = await store.listUserWebhooks(senderUid);
  for (const hook of senderHooks) {
    add(await webhookToTarget(store, hook, senderUid, roomId));
  }
  return targets;
}

export async function fanOutMessageWebhooks(
  storeOrRest: ChatStore | FirestoreRestDeps,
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
    mediaType?: string;
    mediaUrl?: string;
    mediaDurationSec?: number;
  },
  deps: FanOutDeps = {}
): Promise<FanOutResult> {
  const store = asStore(storeOrRest);
  const nowMs = deps.nowMs ?? Date.now();
  const payload: WebhookEventPayload = buildWebhookPayload(
    roomId,
    roomName,
    message,
    nowMs
  );
  const targets = await collectTargets(store, roomId, message.senderUid);
  return deliverToTargets(store, kv, targets, payload, (t) => `webhook:${message.id}:${t.webhookId}`, deps, nowMs);
}

// Room tasks (0015): task.created goes ONLY to the assignee's own
// enabled+active webhooks scoped to this room — the same gate,
// dedupe, retries and auto-pause as message.created, so the
// assignee's inbox receives the task like any room event.
export async function fanOutTaskCreatedWebhooks(
  storeOrRest: ChatStore | FirestoreRestDeps,
  kv: any,
  roomId: string,
  roomName: string,
  task: TaskCreatedWebhookPayload['task'],
  deps: FanOutDeps = {}
): Promise<FanOutResult> {
  const store = asStore(storeOrRest);
  const nowMs = deps.nowMs ?? Date.now();
  return fanOutTaskEventWebhooks(
    store, kv, roomId, roomName, 'task.created', task, task.assigneeUid, deps
  );
}

// Completion approval (0018): one task event to ONE recipient's own
// webhooks — review_requested to the source, review_decided to the
// assignee. Dedupe key carries event + sentAt so a re-request after
// a rejection is a fresh delivery, while retries of the same send
// still dedupe.
export async function fanOutTaskEventWebhooks(
  storeOrRest: ChatStore | FirestoreRestDeps,
  kv: any,
  roomId: string,
  roomName: string,
  event: TaskWebhookEvent,
  task: TaskCreatedWebhookPayload['task'],
  recipientUid: string,
  deps: FanOutDeps = {},
  decision?: 'approved' | 'rejected'
): Promise<FanOutResult> {
  const store = asStore(storeOrRest);
  const nowMs = deps.nowMs ?? Date.now();
  const payload = buildTaskWebhookPayload(event, roomId, roomName, task, nowMs, decision);
  const targets: WebhookTarget[] = [];
  const hooks = await store.listUserWebhooks(recipientUid);
  for (const hook of hooks) {
    const target = await webhookToTarget(store, hook, recipientUid, roomId);
    if (target) targets.push(target);
  }
  return deliverToTargets(
    store, kv, targets, payload,
    (t) => `webhook:task:${task.id}:${event}:${payload.sentAt}:${t.webhookId}`,
    deps, nowMs
  );
}

async function deliverToTargets(
  store: ChatStore,
  kv: any,
  targets: WebhookTarget[],
  payload: WebhookPayload,
  dedupeKeyFor: (target: WebhookTarget) => string,
  deps: FanOutDeps,
  nowMs: number
): Promise<FanOutResult> {
  const result: FanOutResult = { attempted: 0, delivered: 0, failed: 0, paused: [] };
  for (const target of targets) {
    const dedupeKey = dedupeKeyFor(target);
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
    if (delivery.delivered) {
      result.delivered++;
      await store.patchWebhook(target.ownerUid, target.webhookId, {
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
      await store.patchWebhook(target.ownerUid, target.webhookId, patch);
    }
  }
  return result;
}
