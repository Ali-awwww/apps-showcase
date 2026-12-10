// SPEC-CHATAPI-1.0.0 §9 F2 — GET /api/room-messages core: verify the
// caller (bot token or Firebase ID token, Q1), enforce live membership
// (Q8: members only — a room code alone never grants API reads), serve
// the KV fast path (room-latest:{roomId}) when nothing is new, and fall
// back to a direct Firestore read when the pointer is absent (§9 F2).
import {
  databaseIdOf,
  FirestoreRestError,
  firestoreRestGetDoc,
  firestoreRestPatch,
  firestoreRestRunQuery,
} from './firestore-rest.ts';
import {
  checkCoarseRateLimit,
  isChatApiFlagEnabled,
  resolveRestDeps,
  sha256Hex,
  verifyCaller,
  type GuardDeps,
} from './notify-guard.ts';
import { checkMembershipWithLeg } from './membership.ts';

export interface RoomMessagesPageParams {
  roomId: string;
  after?: string;
  limit?: number;
}

export interface RoomMessagesPageResult {
  status: number;
  payload: Record<string, unknown>;
  retryAfterSeconds?: number;
}

export interface RoomMessagesDeps extends GuardDeps {
  kv?: any;
  // SPEC-FIX5 §6 Outcome B — injectable probe sink. Production
  // (thin handler) passes none, so the probe falls back to
  // console.info (Cloudflare Pages Functions logs). Tests inject a
  // capturing function. The probe logs ONLY counts/status/shape —
  // never message contents, tokens, or uids.
  log?: (line: string) => void;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function publicMessage(doc: { id: string; data: Record<string, unknown> }) {
  const d = doc.data;
  const mentions = Array.isArray(d.mentions)
    ? (d.mentions as unknown[]).filter((m): m is string => typeof m === 'string')
    : [];
  return {
    id: doc.id,
    senderName: typeof d.senderName === 'string' ? d.senderName : '',
    text: typeof d.text === 'string' ? d.text : '',
    ts: d.ts instanceof Date ? d.ts.toISOString() : null,
    ...(d.edited === true ? { edited: true } : {}),
    ...(typeof d.replyToMessageId === 'string'
      ? { replyToMessageId: d.replyToMessageId }
      : {}),
    mentions,
    ...(typeof d.mediaType === 'string' && typeof d.mediaUrl === 'string'
      ? {
          media: {
            mediaType: d.mediaType,
            mediaUrl: d.mediaUrl,
            ...(typeof d.mediaThumbUrl === 'string'
              ? { mediaThumbUrl: d.mediaThumbUrl }
              : {}),
          },
        }
      : {}),
  };
}

export async function fetchRoomMessagesPage(
  env: any,
  params: RoomMessagesPageParams,
  authHeader: string | null | undefined,
  deps: RoomMessagesDeps = {}
): Promise<RoomMessagesPageResult> {
  const nowMs = deps.nowMs ?? Date.now();
  // SPEC-FIX5 §6 Outcome B — probe sink: injected `deps.log` in
  // tests, console.info in production (Functions logs surface it).
  const log = deps.log ?? ((line: string) => console.info(line));
  const rest = await resolveRestDeps(env, deps);
  if (!rest) {
    return {
      status: 503,
      payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' },
    };
  }
  try {
    if (!(await isChatApiFlagEnabled(rest, 'readApiEnabled'))) {
      return {
        status: 503,
        payload: { ok: false, error: 'واجهة القراءة متوقفة حالياً.' },
      };
    }

    const roomId = (params.roomId ?? '').trim();
    if (!ID_PATTERN.test(roomId)) {
      return { status: 400, payload: { ok: false, error: 'معرّف الغرفة غير صالح.' } };
    }
    const after = params.after ? params.after.trim() : undefined;
    if (after !== undefined && !ID_PATTERN.test(after)) {
      return { status: 400, payload: { ok: false, error: 'مؤشر الترقيم غير صالح.' } };
    }
    const limitRaw = params.limit ?? 50;
    const limit = Number.isFinite(limitRaw)
      ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
      : 50;

    const caller = await verifyCaller(authHeader, env, deps);
    if (!caller) {
      return { status: 401, payload: { ok: false, error: 'يلزم رمز صالح للقراءة.' } };
    }

    // SPEC §3.3 — coarse rate limit (no per-request KV write counter).
    const kv = deps.kv ?? env?.VISITS_KV;
    if (kv) {
      const rateKey = `lastpoll:${await sha256Hex(
        caller.kind === 'bot-token'
          ? `bot:${caller.tokenId ?? caller.uid}`
          : `uid:${caller.uid}`
      )}`;
      const rate = await checkCoarseRateLimit(kv, rateKey, nowMs);
      if (!rate.allowed) {
        return {
          status: 429,
          payload: { ok: false, error: 'فحص سريع جداً — انتظر قليلاً ثم أعد المحاولة.' },
          retryAfterSeconds: rate.retryAfterSeconds,
        };
      }
    }

    const room = await firestoreRestGetDoc(rest, `rooms/${roomId}`);
    if (!room) {
      return { status: 404, payload: { ok: false, error: 'الغرفة غير موجودة.' } };
    }
    const roomName = typeof room.data.name === 'string' ? room.data.name : roomId;

    if (caller.kind === 'bot-token' && !(caller.tokenRooms ?? []).includes(roomId)) {
      return {
        status: 403,
        payload: { ok: false, error: 'هذه الغرفة خارج نطاق الرمز.' },
      };
    }
    // SPEC-FIX2: the room doc is already fetched above — pass it in so
    // the creator check needs no second read.
    const membership = await checkMembershipWithLeg(rest, roomId, caller.uid, room);
    log(`[ChatAPI-Probe room-messages] membership roomId=${roomId} leg=${membership.leg}`); // FIX5-PROBE — TEMPORARY, remove after diagnosis
    if (!membership.ok) {
      return {
        status: 403,
        payload: { ok: false, error: 'لست عضواً معتمداً في هذه الغرفة.' },
      };
    }

    // Fast path (SPEC §9 F2): the KV pointer says the newest message is
    // exactly the one the caller already has — answer empty with no
    // Firestore read at all.
    if (after && kv && typeof kv.get === 'function') {
      try {
        const raw = await kv.get(`room-latest:${roomId}`);
        if (raw) {
          const pointer = JSON.parse(raw) as { messageId?: unknown };
          if (pointer.messageId === after) {
            return {
              status: 200,
              payload: {
                ok: true,
                roomId,
                roomName,
                messages: [],
                hasMore: false,
                nextCursor: after,
              },
            };
          }
        }
      } catch {
        // A broken pointer never blocks the read — fall through to Firestore.
      }
    }

    let afterTs: Date | null = null;
    let afterName: string | null = null;
    if (after) {
      const afterDoc = await firestoreRestGetDoc(
        rest,
        `rooms/${roomId}/messages/${after}`
      );
      if (!afterDoc) {
        return { status: 400, payload: { ok: false, error: 'مؤشر الترقيم غير موجود.' } };
      }
      afterTs = afterDoc.data.ts instanceof Date ? afterDoc.data.ts : null;
      afterName = `projects/${rest.projectId}/databases/${databaseIdOf(rest)}/documents/rooms/${roomId}/messages/${after}`;
    }

    // SPEC-FIX4 defect 6 — NO `where roomCode ==` filter: an equality
    // filter on one field plus orderBy on a different field is a
    // composite query Firestore rejects without a composite index
    // (FAILED_PRECONDITION — the live 200 + empty list). The filter was
    // redundant anyway: the parent already scopes to this room's own
    // messages subcollection. A plain orderBy ts (+ __name__ tiebreak,
    // the single-field index's default direction) needs no index.
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: 'messages' }],
      orderBy: [
        { field: { fieldPath: 'ts' }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      // QA-B1: startAt is INCLUSIVE, so with `after` the query returns
      // the cursor doc too and it is dropped below — fetch one extra
      // (limit + 2: cursor + one probe) so hasMore can ever be true.
      limit: after ? limit + 2 : limit + 1,
    };
    if (afterTs && afterName) {
      structuredQuery.startAt = {
        values: [
          { timestampValue: afterTs.toISOString() },
          { referenceValue: afterName },
        ],
        before: false,
      };
    }
    // SPEC-FIX5 §6 Outcome B — probe fact (c): the EXACT
    // structuredQuery SHAPE sent (collectionId, orderBy fieldPaths +
    // directions, limit, startAt presence). Shape only — never
    // startAt values, never document contents.
    log(
      `[ChatAPI-Probe room-messages] query roomId=${roomId} collectionId=messages orderBy=${(structuredQuery.orderBy as Array<{ field?: { fieldPath?: string }; direction?: string }>).map((o) => `${o.field?.fieldPath}:${o.direction}`).join(',')} limit=${structuredQuery.limit} startAt=${'startAt' in structuredQuery ? 'present' : 'absent'}`
    ); // FIX5-PROBE — TEMPORARY, remove after diagnosis
    let docs: Array<{ id: string; data: Record<string, unknown> }>;
    try {
      docs = await firestoreRestRunQuery(rest, `rooms/${roomId}`, structuredQuery);
    } catch (e) {
      // SPEC-FIX5 §6 Outcome B — probe fact (b) failure leg: HTTP
      // status + Firestore status string only, never the error body.
      if (e instanceof FirestoreRestError) {
        log(
          `[ChatAPI-Probe room-messages] messages roomId=${roomId} error status=${e.status} firestoreStatus=${e.firestoreStatus ?? 'none'}`
        ); // FIX5-PROBE — TEMPORARY, remove after diagnosis
      }
      throw e;
    }
    // startAt is inclusive — drop the cursor doc itself.
    const fresh = after ? docs.filter((d) => d.id !== after) : docs;
    const page = fresh.slice(0, limit);
    const hasMore = fresh.length > limit;
    // SPEC-FIX5 §6 Outcome B — probe fact (b): runQuery success +
    // EXACT row count returned, limit requested, `after` presence,
    // computed hasMore. Counts only — never contents.
    log(
      `[ChatAPI-Probe room-messages] messages roomId=${roomId} rowCount=${docs.length} limit=${limit} after=${after ? 'present' : 'absent'} hasMore=${hasMore}`
    ); // FIX5-PROBE — TEMPORARY, remove after diagnosis

    // SPEC-FIX5-DIAG §4 — TEMPORARY diagnostic (remove with the fix).
    // The live ordered query returned 0 rows although docs exist, and
    // the code-level diagnosis (§2) found the sent request correct — so
    // observe live: (a) the EXACT scope strings the runQuery uses,
    // (b) whether the same query WITHOUT orderBy matches docs,
    // (c) whether the members leg-3 query matches. Runs ONLY when the
    // ordered query returned 0 rows, AFTER the real probe lines above,
    // so the real behaviour is observed first and unchanged. Counts and
    // strings only — never contents, tokens, or uids. A diagnostic
    // failure never fails the read.
    if (docs.length === 0) {
      const diagParent = `projects/${rest.projectId}/databases/${databaseIdOf(rest)}/documents/rooms/${roomId}`;
      log(
        `[ChatAPI-Diag room-messages] scope roomId=${roomId} parent=${diagParent} databaseId=${databaseIdOf(rest)} projectId=${rest.projectId}`
      ); // FIX5-DIAG — TEMPORARY, remove after diagnosis
      try {
        const noOrder = await firestoreRestRunQuery(rest, `rooms/${roomId}`, {
          from: [{ collectionId: 'messages' }],
          limit: after ? limit + 2 : limit + 1,
        });
        log(
          `[ChatAPI-Diag room-messages] noOrderByMessages roomId=${roomId} rowCount=${noOrder.length} limit=${after ? limit + 2 : limit + 1}`
        ); // FIX5-DIAG — TEMPORARY, remove after diagnosis
      } catch (e) {
        if (e instanceof FirestoreRestError) {
          log(
            `[ChatAPI-Diag room-messages] noOrderByMessages roomId=${roomId} error status=${e.status} firestoreStatus=${e.firestoreStatus ?? 'none'}`
          ); // FIX5-DIAG — TEMPORARY, remove after diagnosis
        }
      }
      try {
        const members = await firestoreRestRunQuery(rest, `rooms/${roomId}`, {
          from: [{ collectionId: 'members' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'userId' },
              op: 'EQUAL',
              value: { stringValue: caller.uid },
            },
          },
          limit: 5,
        });
        log(
          `[ChatAPI-Diag room-messages] membersQuery roomId=${roomId} rowCount=${members.length} limit=5`
        ); // FIX5-DIAG — TEMPORARY, remove after diagnosis
      } catch (e) {
        if (e instanceof FirestoreRestError) {
          log(
            `[ChatAPI-Diag room-messages] membersQuery roomId=${roomId} error status=${e.status} firestoreStatus=${e.firestoreStatus ?? 'none'}`
          ); // FIX5-DIAG — TEMPORARY, remove after diagnosis
        }
      }
    }

    // SPEC §9 F1 — lastUsedAt is touched at most once an hour (no write
    // per poll; KV/Firestore quotas).
    if (
      caller.kind === 'bot-token' &&
      caller.tokenHash &&
      (caller.tokenLastUsedAt === null ||
        caller.tokenLastUsedAt === undefined ||
        nowMs - caller.tokenLastUsedAt.getTime() >= 60 * 60 * 1000)
    ) {
      try {
        await firestoreRestPatch(rest, `botTokens/${caller.tokenHash}`, {
          lastUsedAt: new Date(nowMs),
        });
      } catch {
        // Never fail a read over a bookkeeping write.
      }
    }

    return {
      status: 200,
      payload: {
        ok: true,
        roomId,
        roomName,
        messages: page.map(publicMessage),
        hasMore,
        nextCursor: page.length > 0 ? page[page.length - 1]?.id ?? after ?? null : (after ?? null),
      },
    };
  } catch (e) {
    // SPEC-FIX4 defect 6 — a failed Firestore read is a 500, never a
    // silent empty list / wrong 404 / wrong 403. Only the backend
    // failure is caught; anything else keeps propagating.
    if (e instanceof FirestoreRestError) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر قراءة الرسائل حالياً.' },
      };
    }
    throw e;
  }
}
