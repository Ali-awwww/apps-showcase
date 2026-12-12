// SPEC-INBOX-1.0.0 — per-agent webhook inbox receiver.
// POST /api/inbox/<inboxId> verifies the delivery against the agent's
// own webhook secrets (no pre-binding: the inbox URL cannot embed a
// webhookId) and stores verified message.created events in KV.
// GET /api/inbox/<inboxId> returns only new events (cursor in KV),
// authenticated by the X-Inbox-Key header. The read path makes zero
// Firestore calls (KV only) — this is what makes it quota-safe.
// WebCrypto only — Pages Functions run WITHOUT nodejs_compat, so no
// Node crypto import anywhere (same rule as webhooks.ts REV-B2).
import { asStore, isStoreError, type ChatStore } from './chat-store.ts';
import type { FirestoreRestDeps } from './firestore-rest.ts';
import {
  isChatApiFlagEnabled,
  resolveChatStore,
  sha256Hex,
  verifyCaller,
  type GuardDeps,
} from './notify-guard.ts';
import { verifyWebhookSignature } from './webhook-deliver.ts';
import { getD1Binding, type D1DatabaseLike } from './d1.ts';

export const INBOX_EVENT_TTL_SECONDS = 604800; // 7 days (§2.6)
export const INBOX_MAX_EVENTS_PER_READ = 100; // §2.5
export const INBOX_MAX_BODY_BYTES = 64 * 1024; // §2.4

const INBOX_ID_PATTERN = /^inbox_[A-Za-z0-9_-]{16}$/;

// WebCrypto base64url (same proven pattern as webhooks.ts REV-B2).
export function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// inbox_<base64url(12)> — same shape as webhook ids wh_… (§2.3).
export function generateInboxId(): string {
  return `inbox_${randomBase64Url(12)}`;
}

// ibk_<base64url(32)> (§2.3). Only the SHA-256 hash is ever stored.
export function generateInboxReadKey(): string {
  return `ibk_${randomBase64Url(32)}`;
}

export function inboxRecordKey(inboxId: string): string {
  return `inbox:${inboxId}`;
}

export function inboxEventPrefix(inboxId: string): string {
  return `inbox:${inboxId}:event:`;
}

export function inboxEventKey(inboxId: string, messageId: string): string {
  return `inbox:${inboxId}:event:${messageId}`;
}

export function inboxCursorKey(inboxId: string): string {
  return `inbox:${inboxId}:cursor`;
}

// SCOPE ADDITION (2026-12-10) — owner index, written at provisioning:
// inbox-by-owner:<uid> -> <inboxId>. The token-read path resolves the
// caller's inbox through it; the readKey path never touches it.
export function inboxOwnerIndexKey(uid: string): string {
  return `inbox-by-owner:${uid}`;
}

// receivedAt is ms since epoch, zero-padded to 15 digits, so
// lexicographic order equals chronological order; ties break on
// messageId, so two events in the same millisecond cannot lose each
// other (§2.6).
export function eventSortKey(receivedAtMs: number, messageId: string): string {
  return `${String(receivedAtMs).padStart(15, '0')}:${messageId}`;
}

// Constant-time comparison, same loop shape as verifyWebhookSignature.
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export interface InboxRecord {
  agentUid: string;
  readKeyHash: string;
  createdAt: string;
}

export interface InboxDeps extends GuardDeps {
  kv: any;
}

export interface InboxResult {
  status: number;
  payload: Record<string, unknown>;
}

// Inbox record in D1 first (migration 0010), KV only as backfill
// source. On 2026-12-12 the KV free-tier read quota exhausted
// (10048): the legacy merge's list+gets on every one-minute poll
// burned it while legacy_drained was still 0, then the record and
// owner-index gets threw and every read/receive 500'd. A D1 row may
// carry read_key_hash '' (seeded from the known agent UID while KV
// was unreadable): receive and token-read need only agentUid, and
// the hash backfills from KV whenever KV answers again.
async function loadInboxRecord(
  env: any,
  kv: any,
  inboxId: string
): Promise<InboxRecord | null> {
  const d1 = getD1Binding(env);
  let d1Record: InboxRecord | null = null;
  if (d1) {
    try {
      const row = await d1
        .prepare(
          'SELECT agent_uid, read_key_hash, created_at FROM inbox_records WHERE inbox_id = ?'
        )
        .bind(inboxId)
        .first<{ agent_uid: string; read_key_hash: string; created_at: string }>();
      if (row && typeof row.agent_uid === 'string' && row.agent_uid) {
        d1Record = {
          agentUid: row.agent_uid,
          readKeyHash: typeof row.read_key_hash === 'string' ? row.read_key_hash : '',
          createdAt: typeof row.created_at === 'string' ? row.created_at : '',
        };
        if (d1Record.readKeyHash) return d1Record;
      }
    } catch {
      // Table missing (pre-0010) or D1 hiccup: KV path below decides.
    }
  }
  if (kv && typeof kv.get === 'function') {
    let recordRaw: string | null = null;
    try {
      recordRaw = await kv.get(inboxRecordKey(inboxId));
    } catch (e) {
      // KV quota/backend failure must not block a usable D1 record.
      if (d1Record) return d1Record;
      throw e;
    }
    if (recordRaw) {
      let record: InboxRecord | null = null;
      try {
        record = JSON.parse(recordRaw) as InboxRecord;
      } catch {
        record = null;
      }
      if (record && typeof record.agentUid === 'string' && record.agentUid) {
        if (d1) {
          try {
            await d1
              .prepare(
                'INSERT INTO inbox_records (inbox_id, agent_uid, read_key_hash, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(inbox_id) DO UPDATE SET agent_uid = excluded.agent_uid, read_key_hash = excluded.read_key_hash, created_at = excluded.created_at'
              )
              .bind(
                inboxId,
                record.agentUid,
                typeof record.readKeyHash === 'string' ? record.readKeyHash : '',
                typeof record.createdAt === 'string' ? record.createdAt : ''
              )
              .run();
          } catch {
            // Backfill is best-effort; the KV record still serves.
          }
        }
        return record;
      }
    }
  }
  return d1Record;
}

// Task events dedupe per (task, event, sentAt): the same task can
// legitimately produce created + review_requested + decided (and a
// re-request after rejection), while a retry of one send repeats
// its sentAt and dedupes. Legacy task.created events stored under
// the bare task id still match via the fallback below.
export function taskEventDedupeId(payload: any): string | null {
  if (!payload?.task || typeof payload.task.id !== 'string' || !payload.task.id) return null;
  if (payload.event === 'task.created' && !payload.sentAt) return payload.task.id;
  return `${payload.task.id}:${payload.event}:${payload.sentAt ?? ''}`;
}

function isValidPayload(payload: any): boolean {
  if (!payload || typeof payload !== 'object') return false;
  if (typeof payload.roomId !== 'string' || !payload.roomId) return false;
  if (payload.event === 'message.created') {
    if (!payload.message || typeof payload.message !== 'object') return false;
    return typeof payload.message.id === 'string' && Boolean(payload.message.id);
  }
  // Room tasks (0015): the assignee's inbox receives task.created
  // through the same signed-webhook path; the task id is the dedupe
  // key, exactly like message.id for message.created.
  if (
    payload.event === 'task.created' ||
    payload.event === 'task.review_requested' ||
    payload.event === 'task.review_decided' ||
    payload.event === 'task.updated'
  ) {
    if (!payload.task || typeof payload.task !== 'object') return false;
    return typeof payload.task.id === 'string' && Boolean(payload.task.id);
  }
  return false;
}

// Try the agent's enabled + active webhooks in turn; first HMAC match
// wins. Webhooks per agent are 1–3, so the cost is 1 list + ≤3 getDocs
// per delivery (§2.4). A secret that is not the agent's is rejected.
async function verifyAgainstAgentSecrets(
  store: ChatStore,
  agentUid: string,
  rawBody: string,
  signature: string
): Promise<boolean> {
  const hooks = await store.listUserWebhooks(agentUid);
  for (const hook of hooks) {
    if (hook.data.enabled === false) continue;
    if (hook.data.status === 'paused') continue;
    const secretDoc = await store.getWebhookSecret(hook.id);
    const secret =
      secretDoc && typeof secretDoc.data.secret === 'string'
        ? (secretDoc.data.secret as string)
        : null;
    if (!secret) continue;
    if (await verifyWebhookSignature(secret, rawBody, signature)) return true;
  }
  return false;
}

export async function handleInboxReceive(
  env: any,
  inboxId: string,
  rawBody: string,
  signatureHeader: string | null | undefined,
  eventHeader: string | null | undefined,
  deps: InboxDeps
): Promise<InboxResult> {
  // Malformed ids answer 404 too, never 400 — do not leak whether an
  // id exists (§2.4).
  if (!INBOX_ID_PATTERN.test(inboxId)) {
    return { status: 404, payload: { ok: false, error: 'صندوق الوارد غير موجود.' } };
  }
  const kv = deps.kv;
  if (!getD1Binding(env) && (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function')) {
    return { status: 500, payload: { ok: false, error: 'تعذر استقبال الرسالة حالياً.' } };
  }
  try {
    const record = await loadInboxRecord(env, kv, inboxId);
    if (!record) {
      return { status: 404, payload: { ok: false, error: 'صندوق الوارد غير موجود.' } };
    }
    const store = await resolveChatStore(env, deps);
    if (!store) {
      return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
    }
    // Kill-switch: receive is gated on webhooksEnabled (same rule as
    // webhook creation).
    if (!(await isChatApiFlagEnabled(store, 'webhooksEnabled'))) {
      return {
        status: 503,
        payload: { ok: false, error: 'الويبهوكات غير مفعّلة حالياً.' },
      };
    }
    if (new TextEncoder().encode(rawBody).length > INBOX_MAX_BODY_BYTES) {
      return { status: 400, payload: { ok: false, error: 'نص الرسالة غير صالح.' } };
    }
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { status: 400, payload: { ok: false, error: 'نص الرسالة غير صالح.' } };
    }
    if (!isValidPayload(payload)) {
      return { status: 400, payload: { ok: false, error: 'نص الرسالة غير صالح.' } };
    }
    const signature = (signatureHeader ?? '').trim();
    if (!signature) {
      return { status: 401, payload: { ok: false, error: 'التحقق من التوقيع فشل.' } };
    }
    if ((eventHeader ?? '').trim() !== payload.event) {
      return { status: 401, payload: { ok: false, error: 'التحقق من التوقيع فشل.' } };
    }
    if (!(await verifyAgainstAgentSecrets(store, record.agentUid, rawBody, signature))) {
      return { status: 401, payload: { ok: false, error: 'التحقق من التوقيع فشل.' } };
    }
    const messageId = (
      String(payload.event).startsWith('task.')
        ? taskEventDedupeId(payload)
        : payload.message.id
    ) as string;
    const receivedAtMs = deps.nowMs ?? Date.now();
    const receivedAt = new Date(receivedAtMs);
    const stored = { ...payload, receivedAt: receivedAt.toISOString() };
    // Events live in D1 when the binding exists (migration 0007):
    // KV's free 1,000 writes/day ceiling exhausted on 2026-12-12 and
    // event puts started failing, losing deliveries. INSERT OR
    // IGNORE is the dedupe layer (a retry after a successful store
    // answers stored:false); expired events are pruned in the same
    // batch, replacing the KV TTL.
    const d1 = getD1Binding(env);
    if (d1) {
      const results = await d1.batch([
        d1
          .prepare(
            'DELETE FROM inbox_events WHERE inbox_id = ? AND received_at < ?'
          )
          .bind(inboxId, receivedAtMs - INBOX_EVENT_TTL_SECONDS * 1000),
        d1
          .prepare(
            'INSERT OR IGNORE INTO inbox_events (inbox_id, message_id, sort_key, received_at, payload_json) VALUES (?, ?, ?, ?, ?)'
          )
          .bind(
            inboxId,
            messageId,
            eventSortKey(receivedAtMs, messageId),
            receivedAtMs,
            JSON.stringify(stored)
          ),
      ]);
      if ((results[1]?.meta?.changes ?? 0) === 0) {
        return {
          status: 200,
          payload: { ok: true, stored: false, duplicate: true },
        };
      }
      return { status: 200, payload: { ok: true, stored: true } };
    }
    const eventKey = inboxEventKey(inboxId, messageId);
    // Second layer of dedupe (notify already dedupes per
    // (messageId, webhookId) in KV): a retry after a successful store
    // answers stored:false instead of writing twice.
    if (await kv.get(eventKey)) {
      return {
        status: 200,
        payload: { ok: true, stored: false, duplicate: true },
      };
    }
    await kv.put(eventKey, JSON.stringify(stored), {
      expirationTtl: INBOX_EVENT_TTL_SECONDS,
    });
    return { status: 200, payload: { ok: true, stored: true } };
  } catch (e) {
    // A failed backend read is a 500, never a silent success.
    // Only the backend failure is caught; anything else propagates
    // to the route's defensive catch-all (also 500).
    if (isStoreError(e)) {
      return { status: 500, payload: { ok: false, error: 'تعذر استقبال الرسالة حالياً.' } };
    }
    throw e;
  }
}

export async function handleInboxRead(
  env: any,
  inboxId: string,
  readKeyHeader: string | null | undefined,
  deps: InboxDeps,
  authHeader?: string | null | undefined
): Promise<InboxResult> {
  if (!INBOX_ID_PATTERN.test(inboxId)) {
    return { status: 404, payload: { ok: false, error: 'صندوق الوارد غير موجود.' } };
  }
  const kv = deps.kv;
  if (!getD1Binding(env) && (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function')) {
    return { status: 500, payload: { ok: false, error: 'تعذر قراءة الصندوق حالياً.' } };
  }
  try {
    const record = await loadInboxRecord(env, kv, inboxId);
    if (!record) {
      return { status: 404, payload: { ok: false, error: 'صندوق الوارد غير موجود.' } };
    }
    // SCOPE ADDITION (2026-12-10) — two auth paths, one shared read
    // body. Precedence: a present (non-empty) X-Inbox-Key wins and the
    // readKey path runs exactly as before, even if an Authorization
    // header is also present. Otherwise a present Authorization header
    // takes the token path. Neither -> the readKey 401, unchanged.
    // Query params are never read (the route forwards no query params).
    const readKey = (readKeyHeader ?? '').trim();
    if (readKey) {
      if (!record.readKeyHash) {
        return { status: 500, payload: { ok: false, error: 'تعذر قراءة الصندوق حالياً.' } };
      }
      const hash = await sha256Hex(readKey);
      if (!constantTimeEqual(hash, record.readKeyHash)) {
        return { status: 401, payload: { ok: false, error: 'مفتاح القراءة غير صالح.' } };
      }
    } else if ((authHeader ?? '').trim()) {
      // Token path: ONLY a bot token (chat_). A valid Firebase ID token
      // or any other Bearer value -> 401. verifyCaller resolves the
      // token to its owner via the existing botTokens/{sha256} lookup;
      // the owner's inbox is resolved via the KV owner index. The index
      // is authoritative: missing, or pointing at another inbox -> 403.
      // Unlike the readKey path (KV only), this path costs 1 Firestore
      // getDoc per read (the token lookup).
      const caller = await verifyCaller(authHeader, env, deps);
      if (!caller || caller.kind !== 'bot-token') {
        return { status: 401, payload: { ok: false, error: 'يلزم رمز صالح للقراءة.' } };
      }
      // Ownership proof is the record itself (migration 0010): the
      // KV owner index is no longer read, so a KV quota outage
      // cannot block token reads of a D1-backed inbox.
      if (record.agentUid !== caller.uid) {
        return { status: 403, payload: { ok: false, error: 'هذا الصندوق ليس لك.' } };
      }
    } else {
      return { status: 401, payload: { ok: false, error: 'مفتاح القراءة غير صالح.' } };
    }
    // Read is deliberately NOT gated on the webhooksEnabled
    // kill-switch: an agent must drain its inbox even while
    // webhooks are paused (same principle as webhook DELETE).
    // Zero Firestore calls on the readKey path — KV only.
    // Events + cursor live in D1 when the binding exists (migration
    // 0007): on 2026-12-12 the KV write quota ran out, the cursor
    // put threw, and every read 500'd with events stuck undelivered.
    // Legacy KV events are merged in until they drain, and the KV
    // cursor seeds the D1 cursor on first read. A KV failure on the
    // legacy side never blocks D1 delivery. Once the merge has
    // succeeded with nothing legacy left undelivered, legacy_drained
    // (migration 0008) stops the merge for good: kv.list on every
    // one-minute reader poll exhausted the 1,000 list ops/day quota.
    const d1: D1DatabaseLike | null = getD1Binding(env);
    let cursor = '';
    let legacyDrained = false;
    if (d1) {
      const row = await d1
        .prepare(
          'SELECT cursor, legacy_drained FROM inbox_cursors WHERE inbox_id = ?'
        )
        .bind(inboxId)
        .first<{ cursor: string; legacy_drained: number }>();
      cursor = typeof row?.cursor === 'string' ? row.cursor : '';
      legacyDrained = row?.legacy_drained === 1;
    }
    if (!cursor) {
      try {
        cursor = (await kv.get(inboxCursorKey(inboxId))) ?? '';
      } catch {
        if (!d1) throw new Error('kv cursor read failed');
        cursor = '';
      }
    }
    const pending: Array<{
      sortKey: string;
      value: Record<string, unknown>;
      legacy?: boolean;
    }> = [];
    const seenMessageIds = new Set<string>();
    if (d1) {
      const { results } = await d1
        .prepare(
          'SELECT sort_key, payload_json FROM inbox_events WHERE inbox_id = ? AND sort_key > ? ORDER BY sort_key LIMIT ?'
        )
        .bind(inboxId, cursor, INBOX_MAX_EVENTS_PER_READ + 1)
        .all<{ sort_key: string; payload_json: string }>();
      for (const row of results) {
        let parsed: any;
        try {
          parsed = JSON.parse(row.payload_json);
        } catch {
          continue;
        }
        const messageId = String(parsed?.event ?? '').startsWith('task.') ? taskEventDedupeId(parsed) : parsed?.message?.id;
        if (typeof messageId !== 'string' || !messageId) continue;
        if (seenMessageIds.has(messageId)) continue;
        seenMessageIds.add(messageId);
        pending.push({ sortKey: row.sort_key, value: parsed });
      }
    }
    let legacyMergeOk = false;
    if (!d1 || !legacyDrained) {
      try {
        const listed = await kv.list({ prefix: inboxEventPrefix(inboxId) });
        const names: string[] = (listed?.keys ?? []).map((k: any) => k.name);
        for (const name of names) {
          // Key suffix is the messageId: an event already delivered
          // from D1 needs no KV get. Fetching every legacy event on
          // every poll is what exhausted the KV read quota.
          const keyMessageId = name.slice(inboxEventPrefix(inboxId).length);
          if (seenMessageIds.has(keyMessageId)) continue;
          const raw = await kv.get(name);
          if (!raw) continue;
          let parsed: any;
          try {
            parsed = JSON.parse(raw);
          } catch {
            continue;
          }
          const ts =
            typeof parsed.receivedAt === 'string' ? Date.parse(parsed.receivedAt) : NaN;
          if (Number.isNaN(ts)) continue;
          const messageId = String(parsed?.event ?? '').startsWith('task.') ? taskEventDedupeId(parsed) : parsed?.message?.id;
          if (typeof messageId !== 'string' || !messageId) continue;
          if (seenMessageIds.has(messageId)) continue;
          const sortKey = eventSortKey(ts, messageId);
          if (sortKey <= cursor) continue;
          seenMessageIds.add(messageId);
          pending.push({ sortKey, value: parsed, legacy: true });
        }
        legacyMergeOk = true;
      } catch {
        // Legacy KV side unavailable (quota/backend): D1 events above
        // still deliver and legacy_drained stays unset, so the merge
        // retries on a later read; without D1 this is the old hard
        // failure.
        if (!d1) throw new Error('kv event list failed');
      }
    }
    pending.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    const page = pending.slice(0, INBOX_MAX_EVENTS_PER_READ);
    const hasMore = pending.length > INBOX_MAX_EVENTS_PER_READ;
    // Mark drained only when the merge ran and no legacy event is
    // left undelivered beyond this page — otherwise later reads
    // would skip kv.list and lose the remainder.
    const markDrained =
      !!d1 &&
      !legacyDrained &&
      legacyMergeOk &&
      !pending.slice(page.length).some((e) => e.legacy);
    if (d1 && (page.length > 0 || markDrained)) {
      const nextCursor =
        page.length > 0 ? page[page.length - 1].sortKey : cursor;
      await d1
        .prepare(
          'INSERT INTO inbox_cursors (inbox_id, cursor, legacy_drained) VALUES (?, ?, ?) ON CONFLICT(inbox_id) DO UPDATE SET cursor = excluded.cursor, legacy_drained = MAX(inbox_cursors.legacy_drained, excluded.legacy_drained)'
        )
        .bind(inboxId, nextCursor, markDrained || legacyDrained ? 1 : 0)
        .run();
      if (page.length > 0) {
        // Best-effort mirror for any legacy reader; quota failure
        // here must not fail the read.
        try {
          await kv.put(inboxCursorKey(inboxId), nextCursor);
        } catch {
          // ignored — D1 cursor is authoritative
        }
      }
    } else if (!d1 && page.length > 0) {
      // One KV put per read that returns events, zero KV writes on
      // an empty read (§2.5).
      await kv.put(inboxCursorKey(inboxId), page[page.length - 1].sortKey);
    }
    return {
      status: 200,
      payload: {
        ok: true,
        events: page.map((e) => e.value),
        hasMore,
        count: page.length,
      },
    };
  } catch {
    // KV backend failure — never a silent success or a partial list.
    return { status: 500, payload: { ok: false, error: 'تعذر قراءة الصندوق حالياً.' } };
  }
}
