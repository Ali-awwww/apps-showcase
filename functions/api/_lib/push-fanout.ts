// SPEC-NOTIF-1.1.0 §9 F2 / B9 (+B13 counters) — push fan-out, run by
// afterMessageWritten after the webhooks step. Recipients come from D1
// only (never from the client): every approved member except the
// sender, minus users who switched push off, minus members who muted
// this room. One encrypted Web Push POST per subscription; a 404/410
// deletes the subscription at once; one device failing never stops
// the others. Daily counters live in KV (push-count:{date} /
// push-failed:{date}); a missing KV binding degrades to no counting,
// never to a failed message.
import { asStore, type ChatStore } from './chat-store.ts';
import type { FirestoreRestDeps } from './firestore-rest.ts';
import { buildPushPayload, sendWebPush } from './web-push.ts';

export interface PushFanOutDeps {
  deliverFetch?: typeof fetch;
  nowMs?: number;
}

export interface PushFanOutResult {
  attempted: number;
  sent: number;
  failed: number;
  expired: number;
}

function dayKey(prefix: string, nowMs: number): string {
  return `${prefix}:${new Date(nowMs).toISOString().slice(0, 10)}`;
}

async function bumpCounter(kv: any, key: string, by: number): Promise<void> {
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') return;
  if (by <= 0) return;
  try {
    const current = Number((await kv.get(key)) ?? 0) || 0;
    await kv.put(key, String(current + by));
  } catch {
    // Best effort — a missing KV binding must never fail the message.
  }
}

export async function fanOutPushNotifications(
  storeOrRest: ChatStore | FirestoreRestDeps,
  kv: any,
  env: any,
  roomId: string,
  roomName: string,
  message: {
    id: string;
    senderName: string;
    senderUid: string;
    viaApi?: boolean;
    // SPEC-NOTIF11-1.0.0 §2 slice 2 — the message text, passed through
    // to buildPushPayload (SC15 revoked by Ali 2026-12-11). Absent for
    // attachment-only messages; buildPushPayload then omits the key.
    text?: string;
  },
  deps: PushFanOutDeps = {}
): Promise<PushFanOutResult> {
  const store = asStore(storeOrRest);
  const nowMs = deps.nowMs ?? Date.now();
  const result: PushFanOutResult = { attempted: 0, sent: 0, failed: 0, expired: 0 };
  const members = await store.listRoomMembers(roomId);
  const recipientUids: string[] = [];
  const seenUids = new Set<string>();
  for (const member of members) {
    if (member.data.status !== 'approved') continue;
    const uid = typeof member.data.userId === 'string' ? member.data.userId : null;
    if (!uid || uid === message.senderUid || seenUids.has(uid)) continue;
    seenUids.add(uid);
    recipientUids.push(uid);
  }
  if (recipientUids.length === 0) return result;
  // Per-recipient gates: the master switch, then this room's mute.
  const eligible: string[] = [];
  for (const uid of recipientUids) {
    if ((await store.getPushSetting(uid)) === false) continue;
    if ((await store.getPushMute(uid, roomId)) === true) continue;
    eligible.push(uid);
  }
  if (eligible.length === 0) return result;
  const subsByUid = await store.listPushSubscriptionsForUsers(eligible);
  const payload = buildPushPayload(roomId, message.id, message.senderName, roomName, message.text);
  for (const uid of eligible) {
    for (const sub of subsByUid[uid] ?? []) {
      result.attempted++;
      const outcome = await sendWebPush(sub, payload, env, {
        fetchImpl: deps.deliverFetch,
        nowMs,
      });
      if (outcome.status === 'delivered') {
        result.sent++;
      } else if (outcome.status === 'expired') {
        result.expired++;
        try {
          await store.deletePushSubscription(sub.endpoint);
        } catch {
          // Best effort — the next send retries the delete.
        }
      } else {
        result.failed++;
      }
    }
  }
  await bumpCounter(kv, dayKey('push-count', nowMs), result.sent);
  await bumpCounter(kv, dayKey('push-failed', nowMs), result.failed);
  return result;
}
