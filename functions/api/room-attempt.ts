import { resolveKv } from './_lib/kv-d1.ts';
// POST /api/room-attempt — server-side attempt limiting for the room-code
// gate (SECFIX-1 FIX-1, F1 narrowed).
//
// Why a Functions endpoint backed by KV, not a Firestore-rules counter:
// Firestore rules cannot count — they have no aggregation, no per-IP
// knowledge and no time windows — and a rules-side counter would need a
// client-writable doc per attempt, which the attacker controls (forge /
// reset / delete it), so it would enforce nothing against the party it
// limits. This endpoint runs server-side with the real client IP
// (cf-connecting-ip), a KV counter and a fixed window — the same pattern
// as the chat quota (functions/api/chat.ts).
//
// Numbers (spec §4 proposal, adopted unchanged — Q1/Q6): 10 failed
// attempts per room per IP per 15 minutes, then the gate refuses even a
// correct code until the window ends.
//
// Fail-CLOSED: a missing KV binding or any KV error answers 503 with
// allowed:false — the gate refuses rather than letting an uncounted
// attempt through. (The CLIENT helper fails open only when the endpoint
// itself is unreachable — the static GitHub Pages copy has no Functions
// at all — see src/services/room-attempt.ts.)
//
// The client IP is never stored raw: the KV key carries the first 16 hex
// chars of its SHA-256, so no IP addresses sit in KV.

export const ROOM_ATTEMPT_MAX_FAILURES = 10;
export const ROOM_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

// Mirrored in src/services/room-attempt.ts (the Functions bundle cannot
// import src/ — keep the two in sync; the test pins them equal).
export const ROOM_ATTEMPT_LOCKOUT_MESSAGE =
  'تم تجاوز عدد المحاولات المسموح. حاول لاحقاً.';

const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const KV_KEY_PREFIX = 'room-attempt:';
const IP_HASH_HEX_LENGTH = 16;

export interface RoomAttemptKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface RoomAttemptState {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  failures: number;
}

interface AttemptRecord {
  failures: number;
  windowStart: number;
}

export async function hashClientIp(ip: string): Promise<string> {
  const bytes = new TextEncoder().encode(ip);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return hex.slice(0, IP_HASH_HEX_LENGTH);
}

function attemptKey(roomId: string, ipHash: string): string {
  return `${KV_KEY_PREFIX}${roomId}:${ipHash}`;
}

function parseRecord(raw: string | null): AttemptRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AttemptRecord>;
    if (
      typeof parsed.failures === 'number' &&
      typeof parsed.windowStart === 'number'
    ) {
      return { failures: parsed.failures, windowStart: parsed.windowStart };
    }
    return null;
  } catch {
    return null;
  }
}

function stateFromRecord(
  record: AttemptRecord | null,
  nowMs: number
): RoomAttemptState {
  if (!record || nowMs - record.windowStart >= ROOM_ATTEMPT_WINDOW_MS) {
    return {
      allowed: true,
      remaining: ROOM_ATTEMPT_MAX_FAILURES,
      retryAfterMs: 0,
      failures: 0,
    };
  }
  const failures = record.failures;
  if (failures >= ROOM_ATTEMPT_MAX_FAILURES) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterMs: record.windowStart + ROOM_ATTEMPT_WINDOW_MS - nowMs,
      failures,
    };
  }
  return {
    allowed: true,
    remaining: ROOM_ATTEMPT_MAX_FAILURES - failures,
    retryAfterMs: 0,
    failures,
  };
}

export async function checkRoomAttemptLimit(
  kv: RoomAttemptKv,
  roomId: string,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<RoomAttemptState> {
  const ipHash = await hashClientIp(clientIp);
  const raw = await kv.get(attemptKey(roomId, ipHash));
  return stateFromRecord(parseRecord(raw), nowMs);
}

export async function recordRoomAttempt(
  kv: RoomAttemptKv,
  roomId: string,
  clientIp: string,
  outcome: 'failure' | 'success',
  nowMs: number = Date.now()
): Promise<RoomAttemptState> {
  const ipHash = await hashClientIp(clientIp);
  const key = attemptKey(roomId, ipHash);
  if (outcome === 'success') {
    await kv.delete(key);
    return {
      allowed: true,
      remaining: ROOM_ATTEMPT_MAX_FAILURES,
      retryAfterMs: 0,
      failures: 0,
    };
  }
  const raw = await kv.get(key);
  let record = parseRecord(raw);
  if (!record || nowMs - record.windowStart >= ROOM_ATTEMPT_WINDOW_MS) {
    // First failure in a fresh window (expired window does not extend
    // the lockout — it starts a new one).
    record = { failures: 1, windowStart: nowMs };
  } else {
    record = { failures: record.failures + 1, windowStart: record.windowStart };
  }
  await kv.put(key, JSON.stringify(record), {
    expirationTtl: Math.ceil(ROOM_ATTEMPT_WINDOW_MS / 1000),
  });
  return stateFromRecord(record, nowMs);
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': 'https://apps-showcase.pages.dev',
    },
  });
}

export async function onRequestPost(context: any): Promise<Response> {
  const kv = resolveKv(context?.env) as RoomAttemptKv | undefined;
  try {
    const body = (await context.request.json()) as {
      roomId?: unknown;
      action?: unknown;
    };
    const roomId = typeof body.roomId === 'string' ? body.roomId : '';
    const action = typeof body.action === 'string' ? body.action : '';
    if (!ROOM_ID_PATTERN.test(roomId)) {
      return jsonResponse(
        { ok: false, allowed: false, error: 'معرّف غرفة غير صالح.' },
        400
      );
    }
    if (action !== 'check' && action !== 'failure' && action !== 'success') {
      return jsonResponse(
        { ok: false, allowed: false, error: 'إجراء غير صالح.' },
        400
      );
    }
    // Fail-CLOSED: no KV binding, or any KV error below, refuses the
    // attempt rather than letting it through uncounted.
    if (!kv || typeof kv.get !== 'function') {
      return jsonResponse(
        {
          ok: false,
          allowed: false,
          remaining: 0,
          retryAfterMs: 0,
          error: ROOM_ATTEMPT_LOCKOUT_MESSAGE,
        },
        503
      );
    }
    const clientIp = getClientIp(context.request);
    if (action === 'check') {
      const state = await checkRoomAttemptLimit(kv, roomId, clientIp);
      return jsonResponse(
        { ok: true, ...state },
        state.allowed ? 200 : 429
      );
    }
    const state = await recordRoomAttempt(kv, roomId, clientIp, action);
    // Recording always answers 200: the write itself succeeded, and the
    // state it reports is informational — only a 'check' answers 429,
    // because only a check is a gate decision.
    return jsonResponse({ ok: true, ...state }, 200);
  } catch (err) {
    // Fail-CLOSED on KV errors (and on malformed bodies, which cannot
    // be counted): refuse rather than admit an uncounted attempt.
    console.error('[RoomAttempt] Unexpected error:', err);
    return jsonResponse(
      {
        ok: false,
        allowed: false,
        remaining: 0,
        retryAfterMs: 0,
        error: ROOM_ATTEMPT_LOCKOUT_MESSAGE,
      },
      503
    );
  }
}
