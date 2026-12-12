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
import {
  isAllowedPushEndpoint,
  MAX_PUSH_SUBSCRIPTIONS_PER_USER,
} from './push-endpoint.ts';
import type { FirestoreRestDeps } from './firestore-rest.ts';
import { buildPushPayload, sendWebPush } from './web-push.ts';

export interface PushFanOutDeps {
  deliverFetch?: typeof fetch;
  nowMs?: number;
}

export interface PushFailureOutcome {
  httpStatus: number | null;
  reason: string;
}

export interface PushFanOutResult {
  attempted: number;
  sent: number;
  failed: number;
  expired: number;
  // Why eligible-looking recipients got nothing, counted by reason
  // (push-disabled / room-muted / no-subscription). Counts only —
  // never endpoints, uids, or secrets leave this module.
  skipped: Record<string, number>;
  failures: PushFailureOutcome[];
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
  const result: PushFanOutResult = {
    attempted: 0, sent: 0, failed: 0, expired: 0, skipped: {}, failures: [],
  };
  const skip = (reason: string) => {
    result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
  };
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
    if ((await store.getPushSetting(uid)) === false) { skip('push-disabled'); continue; }
    if ((await store.getPushMute(uid, roomId)) === true) { skip('room-muted'); continue; }
    eligible.push(uid);
  }
  if (eligible.length === 0) return result;
  const subsByUid = await store.listPushSubscriptionsForUsers(eligible);
  const payload = buildPushPayload(roomId, message.id, message.senderName, roomName, message.text);
  for (const uid of eligible) {
    // SPEC-PUSHFIX-1.0.0 defense in depth: registration now rejects
    // non-push-service hosts and caps rows per user, but rows stored
    // before that fix must not keep amplifying. Send only to allowed
    // hosts, at most the cap, most recently seen first.
    const subs = (subsByUid[uid] ?? [])
      .filter((s) => isAllowedPushEndpoint(s.endpoint))
      .sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs || b.createdAtMs - a.createdAtMs)
      .slice(0, MAX_PUSH_SUBSCRIPTIONS_PER_USER);
    if (subs.length === 0) skip('no-subscription');
    for (const sub of subs) {
      result.attempted++;
      const outcome = await sendWebPush(sub, payload, env, {
        fetchImpl: deps.deliverFetch,
        nowMs,
      });
      if (outcome.status === 'delivered') {
        result.sent++;
      } else {
        // Never silent: record the outcome (status + reason only) and
        // leave a developer_logs entry so a non-arriving notification
        // is diagnosable after the fact. No endpoint/keys in either.
        result.failures.push({ httpStatus: outcome.httpStatus, reason: outcome.reason });
        try {
          await store.createDeveloperLog(
            `pushfail-${message.id}-${result.failures.length}-${nowMs}`,
            {
              developerUid: 'system',
              developerUsername: 'push-fanout',
              action: 'push-delivery-failed',
              targetType: 'room',
              targetId: roomId,
              targetLabel: roomName,
              details: JSON.stringify({
                roomId,
                messageId: message.id,
                httpStatus: outcome.httpStatus,
                reason: outcome.reason,
              }),
              ts: new Date(nowMs),
            }
          );
        } catch {
          // Best effort — logging must never fail the message.
        }
        if (outcome.status === 'expired') {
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
  }
  await bumpCounter(kv, dayKey('push-count', nowMs), result.sent);
  await bumpCounter(kv, dayKey('push-failed', nowMs), result.failed);
  return result;
}
