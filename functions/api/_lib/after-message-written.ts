// SPEC-WRITEAPI-1.0.0 §8.1 + SPEC-NOTIF-1.1.0 §9 F2 — one shared
// post-write step, used by both /api/notify (after its authorship
// check) and the write API (after a successful create). The write
// handler never calls /api/notify over HTTP — notify rejects chat_
// tokens by design, and a self-fetch would be a second network hop
// for no reason.
//
// Steps: (1) KV dedupe check notify:{messageId} — if present, return
// { deduped: true }; (2) KV put room-latest:{roomId} (the read-API
// fast-path pointer); (3) KV put notify:{messageId} = '1' (24 h TTL);
// (4) if webhooksEnabled, fanOutMessageWebhooks with the message
// (including viaApi when true); (5) if pushEnabled, fanOutPushNotifications
// (Web Push to approved members except the sender).
//
// The helper does NOT swallow fan-out failures: they propagate, and
// the CALLER decides what that means — notify.ts answers 500 (the
// asymmetry of §8.2: a stored message there is the client's problem
// to retry), while the write handler answers 201 with
// webhooks: { status: 'error' } (a stored send must never look like a
// failure, or the bot retries and duplicates). KV put failures are
// best-effort here (the read path falls back to Firestore directly).
// The PUSH step is the exception: it never propagates — a push
// failure is best-effort by design (the message itself is already in
// the room), so it is caught, counted, and reported as skipped.
import { isChatApiFlagEnabled } from './notify-guard.ts';
import { asStore, type ChatStore } from './chat-store.ts';
import type { FirestoreRestDeps } from './firestore-rest.ts';
import {
  fanOutMessageWebhooks,
  fanOutTaskCreatedWebhooks,
  type FanOutResult,
} from './webhook-fanout.ts';
import { createTasksFromMessage } from './room-tasks.ts';
import { messageDisplayText } from './message-display.ts';
import {
  fanOutPushNotifications,
  type PushFanOutResult,
} from './push-fanout.ts';

export interface AfterMessageWrittenMessage {
  id: string;
  senderName: string;
  senderUid: string;
  text?: string;
  ts?: Date | null;
  mentions?: string[];
  viaApi?: boolean;
  // Voice messages: media identity so the display text can fall back to
  // «رسالة صوتية» and webhook receivers can fetch the audio. The stored
  // message text itself is never rewritten.
  mediaType?: string;
  mediaUrl?: string;
  mediaDurationSec?: number;
}

export interface AfterMessageWrittenDeps {
  deliverFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  nowMs?: number;
  // The Pages env (VAPID_PRIVATE_KEY lives here). The write handler
  // and notify.ts both pass their env through.
  env?: any;
}

export interface PushStepResult {
  status: 'sent' | 'disabled' | 'skipped';
  attempted: number;
  sent: number;
  failed: number;
  expired: number;
  skipped: Record<string, number>;
  failures: Array<{ httpStatus: number | null; reason: string }>;
}

export interface AfterMessageWrittenResult {
  deduped: boolean;
  webhooks: FanOutResult | { skipped: true };
  push: PushStepResult;
  // Room tasks (0015): tasks newly created from this message (the
  // sender is the room's task source and mentioned members).
  tasksCreated: number;
}

const PUSH_SKIPPED: PushStepResult = {
  status: 'skipped', attempted: 0, sent: 0, failed: 0, expired: 0,
  skipped: { deduped: 1 }, failures: [],
};

export async function afterMessageWritten(
  storeOrRest: ChatStore | FirestoreRestDeps | any,
  kv: any,
  roomId: string,
  roomName: string,
  message: AfterMessageWrittenMessage,
  deps: AfterMessageWrittenDeps = {}
): Promise<AfterMessageWrittenResult> {
  const store = asStore(storeOrRest);
  const nowMs = deps.nowMs ?? Date.now();
  // Room tasks (0015) — before the dedupe check, best-effort: the
  // message is already stored, so a task-store failure (e.g. the
  // 0015 migration not applied yet) must never fail the send; the
  // deterministic task ids make a later retry create exactly the
  // missing tasks. task.created then goes to each assignee's own
  // webhooks/inbox under the same webhooksEnabled kill-switch.
  let tasksCreated = 0;
  try {
    const createdTasks = await createTasksFromMessage(store, roomId, message, nowMs);
    tasksCreated = createdTasks.length;
    if (createdTasks.length > 0 && (await isChatApiFlagEnabled(store, 'webhooksEnabled'))) {
      for (const task of createdTasks) {
        try {
          await fanOutTaskCreatedWebhooks(store, kv, roomId, roomName, task, {
            deliverFetch: deps.deliverFetch,
            sleep: deps.sleep,
            nowMs,
          });
        } catch {
          // One assignee's webhook failure never blocks the others
          // or the message (delivery retries/auto-pause already ran).
        }
      }
    }
  } catch {
    tasksCreated = 0;
  }
  const dedupeKey = `notify:${message.id}`;
  if (kv && typeof kv.get === 'function') {
    try {
      if (await kv.get(dedupeKey)) {
        return { deduped: true, webhooks: { skipped: true }, push: PUSH_SKIPPED, tasksCreated };
      }
    } catch {
      // A broken KV read never blocks the post-write step.
    }
  }
  if (kv && typeof kv.put === 'function') {
    try {
      await kv.put(
        `room-latest:${roomId}`,
        JSON.stringify({ messageId: message.id, ts: nowMs })
      );
      await kv.put(dedupeKey, '1', { expirationTtl: 24 * 60 * 60 });
    } catch {
      // Best effort — the read path falls back to Firestore directly.
    }
  }
  let webhooks: FanOutResult | { skipped: true } = { skipped: true };
  let push: PushStepResult = {
    status: 'disabled', attempted: 0, sent: 0, failed: 0, expired: 0,
    skipped: { 'push-disabled-flag': 1 }, failures: [],
  };
  try {
    // One display text for push + webhook/inbox: real text wins, a
    // voice-only message reads «رسالة صوتية», image/video unchanged.
    const displayMessage = { ...message, text: messageDisplayText(message) };
    if (await isChatApiFlagEnabled(store, 'webhooksEnabled')) {
      webhooks = await fanOutMessageWebhooks(store, kv, roomId, roomName, displayMessage, {
        deliverFetch: deps.deliverFetch,
        sleep: deps.sleep,
        nowMs,
      });
    }
    // SPEC-NOTIF-1.1.0 §7 — step (5): the push fan-out. Fail closed on
    // the flag (absent = disabled); a push failure never propagates and
    // never fails the message — it is recorded and the step reports
    // 'skipped' with zero sends.
    if (await isChatApiFlagEnabled(store, 'pushEnabled')) {
      try {
        const fanout: PushFanOutResult = await fanOutPushNotifications(
          store,
          kv,
          deps.env,
          roomId,
          roomName,
          displayMessage,
          { deliverFetch: deps.deliverFetch, nowMs }
        );
        push = {
          status: 'sent',
          attempted: fanout.attempted,
          sent: fanout.sent,
          failed: fanout.failed,
          expired: fanout.expired,
          skipped: fanout.skipped,
          failures: fanout.failures,
        };
      } catch {
        push = { ...PUSH_SKIPPED, skipped: { 'fanout-error': 1 } };
      }
    }
  } catch (err) {
    // Fan-out failed after the dedupe key was written: remove it so
    // the client's retry re-runs the fan-out instead of being
    // deduped away for 24h (webhooks/push lost for this message).
    if (kv && typeof kv.delete === 'function') {
      try { await kv.delete(dedupeKey); } catch { /* best effort */ }
    }
    throw err;
  }
  return { deduped: false, webhooks, push, tasksCreated };
}
