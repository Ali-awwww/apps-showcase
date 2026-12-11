// SPEC-WRITEAPI-1.0.0 §8.1 — one shared post-write step, used by both
// /api/notify (after its authorship check) and the write API (after a
// successful create). The write handler never calls /api/notify over
// HTTP — notify rejects chat_ tokens by design, and a self-fetch would
// be a second network hop for no reason.
//
// Steps: (1) KV dedupe check notify:{messageId} — if present, return
// { deduped: true }; (2) KV put room-latest:{roomId} (the read-API
// fast-path pointer); (3) KV put notify:{messageId} = '1' (24 h TTL);
// (4) if webhooksEnabled, fanOutMessageWebhooks with the message
// (including viaApi when true).
//
// The helper does NOT swallow fan-out failures: they propagate, and
// the CALLER decides what that means — notify.ts answers 500 (the
// asymmetry of §8.2: a stored message there is the client's problem
// to retry), while the write handler answers 201 with
// webhooks: { status: 'error' } (a stored send must never look like a
// failure, or the bot retries and duplicates). KV put failures are
// best-effort here (the read path falls back to Firestore directly).
import { isChatApiFlagEnabled } from './notify-guard.ts';
import { asStore, type ChatStore } from './chat-store.ts';
import type { FirestoreRestDeps } from './firestore-rest.ts';
import {
  fanOutMessageWebhooks,
  type FanOutResult,
} from './webhook-fanout.ts';

export interface AfterMessageWrittenMessage {
  id: string;
  senderName: string;
  senderUid: string;
  text?: string;
  ts?: Date | null;
  mentions?: string[];
  viaApi?: boolean;
}

export interface AfterMessageWrittenDeps {
  deliverFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  nowMs?: number;
}

export interface AfterMessageWrittenResult {
  deduped: boolean;
  webhooks: FanOutResult | { skipped: true };
}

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
  const dedupeKey = `notify:${message.id}`;
  if (kv && typeof kv.get === 'function') {
    try {
      if (await kv.get(dedupeKey)) {
        return { deduped: true, webhooks: { skipped: true } };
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
  if (await isChatApiFlagEnabled(store, 'webhooksEnabled')) {
    webhooks = await fanOutMessageWebhooks(store, kv, roomId, roomName, message, {
      deliverFetch: deps.deliverFetch,
      sleep: deps.sleep,
      nowMs,
    });
  }
  return { deduped: false, webhooks };
}
