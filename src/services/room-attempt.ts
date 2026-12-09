// Client helper for POST /api/room-attempt (SECFIX-1 FIX-1).
//
// Fail-open ONLY on transport failure: when the endpoint itself is
// unreachable — the static GitHub Pages copy has no Functions at all,
// and the dev server may run without it mounted — the check must not
// block room entry, or the static copy loses its rooms entirely. The
// fail-CLOSED guarantee holds wherever the endpoint exists: an explicit
// { allowed:false } answer (lockout 429, or KV failure 503) is always
// honoured and blocks the gate. Recording a failure/success never
// throws: it must never block the user.

// Mirrored in functions/api/room-attempt.ts (the Functions bundle cannot
// import src/ — keep the two in sync; the test pins them equal).
export const ROOM_ATTEMPT_LOCKOUT_MESSAGE =
  'تم تجاوز عدد المحاولات المسموح. حاول لاحقاً.';

export const ROOM_ATTEMPT_MAX_FAILURES = 10;

export interface RoomAttemptCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  // True when the endpoint could not be reached at all — the caller
  // proceeded fail-open. Never true when the endpoint answered.
  degraded: boolean;
}

async function postAttempt(
  roomId: string,
  action: 'check' | 'failure' | 'success',
  fetchImpl: typeof fetch
): Promise<Response> {
  return fetchImpl('/api/room-attempt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId, action }),
  });
}

export async function checkRoomAttempt(
  roomId: string,
  fetchImpl: typeof fetch = fetch
): Promise<RoomAttemptCheckResult> {
  const open: RoomAttemptCheckResult = {
    allowed: true,
    remaining: ROOM_ATTEMPT_MAX_FAILURES,
    retryAfterMs: 0,
    degraded: true,
  };
  try {
    const response = await postAttempt(roomId, 'check', fetchImpl);
    const data = (await response.json()) as Partial<RoomAttemptCheckResult> & {
      ok?: boolean;
    };
    if (typeof data.allowed !== 'boolean') {
      // Non-JSON-shaped answer (e.g. the SPA HTML on the static copy):
      // the endpoint is not there — proceed fail-open.
      console.warn(
        '[room-attempt] endpoint answered without an attempt state — proceeding fail-open.'
      );
      return open;
    }
    return {
      allowed: data.allowed,
      remaining:
        typeof data.remaining === 'number'
          ? data.remaining
          : ROOM_ATTEMPT_MAX_FAILURES,
      retryAfterMs:
        typeof data.retryAfterMs === 'number' ? data.retryAfterMs : 0,
      degraded: false,
    };
  } catch {
    // Unreachable endpoint — proceed fail-open (see the header note).
    console.warn(
      '[room-attempt] endpoint unreachable — proceeding fail-open.'
    );
    return open;
  }
}

export async function recordRoomAttempt(
  roomId: string,
  outcome: 'failure' | 'success',
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  try {
    await postAttempt(roomId, outcome, fetchImpl);
  } catch {
    // Recording must never block the user; a lost record only means
    // one failed attempt goes uncounted.
  }
}
