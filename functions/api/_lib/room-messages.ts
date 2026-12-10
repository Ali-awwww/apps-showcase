// SPEC-CHATAPI-1.0.0 §9 F2 — GET /api/room-messages core: verify the
// caller (bot token or Firebase ID token, Q1), enforce live membership
// (Q8: members only — a room code alone never grants API reads), serve
// the KV fast path (room-latest:{roomId}) when nothing is new, and fall
// back to a direct Firestore read when the pointer is absent (§9 F2).
import {
  databaseIdOf,
  FirestoreRestError,
  firestoreRestGetDoc,
  firestoreRestListAll,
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

    // The `after` cursor must exist (400 otherwise) — validated by a
    // getDoc, which works live. Its ts is NOT needed anymore: the
    // list-based read pages by document id in the sorted order.
    if (after) {
      const afterDoc = await firestoreRestGetDoc(
        rest,
        `rooms/${roomId}/messages/${after}`
      );
      if (!afterDoc) {
        return { status: 400, payload: { ok: false, error: 'مؤشر الترقيم غير موجود.' } };
      }
    }

    // SPEC-FIX5 H3 — the messages read no longer uses runQuery: it
    // systematically returns 0 rows live (proven 18:18 +03 — ordered,
    // no-orderBy AND members runQueries all 0 while getDoc/list work
    // and the docs exist). List the subcollection (GET, proven live)
    // and sort + page in memory. The old runQuery + startAt machinery
    // (SPEC-FIX4) is gone with it; the cursor is now the document's
    // index in the sorted order.
    // SPEC-FIX5 §6 Outcome B — probe fact (c), adapted: the list call
    // shape (collectionId + pageSize). Shape only — never contents.
    log(
      `[ChatAPI-Probe room-messages] list roomId=${roomId} collectionId=messages pageSize=100`
    ); // FIX5-PROBE — TEMPORARY, remove after diagnosis
    let listed: Array<{ id: string; data: Record<string, unknown> }>;
    try {
      listed = await firestoreRestListAll(rest, `rooms/${roomId}/messages`);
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
    // OrderBy-ts contract, preserved: a doc missing `ts` (or with a
    // non-Date ts) has no position in the ts order — a working orderBy
    // query excludes it — so it is excluded here too, and the
    // endpoint's observable contract is unchanged. Sort by ts ASC,
    // tiebreak by document id ASC (the old __name__ tiebreak).
    const candidates = listed
      .filter((d) => d.data.ts instanceof Date)
      .sort((a, b) => {
        const ta = (a.data.ts as Date).getTime();
        const tb = (b.data.ts as Date).getTime();
        if (ta !== tb) return ta - tb;
        return a.id.localeCompare(b.id);
      });
    // Page by the cursor's index in the sorted order. A ts-less
    // cursor doc is not among the candidates (findIndex -1 → slice(0)
    // returns all ts docs) — exactly the old startAt-less behaviour,
    // when no startAt was sent for it either.
    const fresh = after
      ? candidates.slice(candidates.findIndex((d) => d.id === after) + 1)
      : candidates;
    const page = fresh.slice(0, limit);
    const hasMore = fresh.length > limit;
    // SPEC-FIX5 §6 Outcome B — probe fact (b): list success + EXACT
    // candidate row count, limit requested, `after` presence,
    // computed hasMore. Counts only — never contents.
    log(
      `[ChatAPI-Probe room-messages] messages roomId=${roomId} rowCount=${candidates.length} limit=${limit} after=${after ? 'present' : 'absent'} hasMore=${hasMore}`
    ); // FIX5-PROBE — TEMPORARY, remove after diagnosis

    // SPEC-FIX5-DIAG §4 — TEMPORARY diagnostic (remove with the fix).
    // The live ordered query returned 0 rows although docs exist, and
    // the code-level diagnosis (§2) found the sent request correct — so
    // observe live: (a) the EXACT scope strings the runQuery uses,
    // (b) whether the same query WITHOUT orderBy matches docs,
    // (c) whether the members leg-3 query matches. Runs ONLY when the
    // list-based read found 0 candidate rows, AFTER the real probe
    // lines above, so the real behaviour is observed first and
    // unchanged. Counts and strings only — never contents, tokens, or
    // uids. A diagnostic failure never fails the read.
    if (candidates.length === 0) {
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
