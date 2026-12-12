// SPEC-D1-1.0.0 §7 — shared client for the D1-backed API: one place
// for the Firebase ID token, the Arabic error off the wire, and the
// polling discipline (§7.2: pause when hidden, 429 back-off doubling
// capped at 60 s, keep-last-data, quiet error after 3 failures).
// Firebase Auth stays (the ID token is still the credential); only
// the data source moved from the Firestore SDK to these endpoints.
import { auth } from '../lib/firebase';

// ISO strings leave the API (D2); Firestore Timestamps are gone from
// the client. Accepts an ISO string, a Date (tests), or null.
export function isoToDateOrNull(value: unknown): Date | null {
  if (typeof value === 'string' && value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (value instanceof Date) return value;
  return null;
}

export class ApiError extends Error {
  readonly status: number;
  // The full JSON error payload, when the server sent one (SPEC-DELUSER
  // §6.1: the 409 creator-block carries `rooms` here so the client can
  // render the blocking room names). Absent on unparseable bodies.
  readonly payload?: Record<string, unknown>;
  // SPEC-DELUSER-FIX2 §5 slice 2 — machine-readable reason code:
  // 'timeout' for a deadline abort, or the server's `code` field
  // (e.g. 'sa_exchange') when the payload carries one.
  readonly code?: string;

  constructor(
    status: number,
    message: string,
    payload?: Record<string, unknown>,
    code?: string
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
    this.code =
      code ??
      (payload && typeof payload.code === 'string' ? payload.code : undefined);
  }
}

export interface ApiFetchDeps {
  fetchImpl?: typeof fetch;
  getIdToken?: () => Promise<string>;
}

export async function getIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('يلزم تسجيل الدخول أولاً.');
  return user.getIdToken();
}

export interface ApiFetchOptions extends ApiFetchDeps {
  method?: string;
  body?: Record<string, unknown> | null;
  // 'required' (default): a signed-in user, Bearer ID token.
  // 'none': public endpoint, no Authorization header.
  auth?: 'required' | 'none';
  // Message when the server answers without a JSON error body.
  defaultError?: string;
  // SPEC-DELUSER-FIX2 §5 slice 2 — per-call deadline in ms (default
  // 30_000). The deadline covers getIdToken() AND the fetch, so a hung
  // request always surfaces within timeoutMs total. On expiry the
  // call rejects with an ApiError carrying code 'timeout' (status 0:
  // no HTTP response was ever received).
  timeoutMs?: number;
}

// One JSON round trip. Throws ApiError (with the server's Arabic
// message and status) on any non-2xx — callers never see a raw
// Response, and a 429 stays distinguishable for the poller.
export async function apiFetch(
  path: string,
  options: ApiFetchOptions = {}
): Promise<Record<string, unknown>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  // SPEC-DELUSER-FIX2 R1 — one shared deadline for the token fetch AND
  // the request: a hung call must surface within timeoutMs total, and
  // busyKey must always clear (the caller's finally only runs if this
  // promise settles). The signal (AbortSignal.timeout: MDN Baseline
  // Widely Available — Chrome 103+, Firefox 100, Safari 16, and Web
  // Workers) cancels the in-flight request; the race is what
  // guarantees the caller settles even if the fetch ignores the signal
  // or the token refresh hangs before any byte is sent.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutError = () =>
    new ApiError(
      0,
      'انتهت مهلة الاتصال. تحقق من الاتصال وأعد المحاولة.',
      undefined,
      'timeout'
    );
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError()), timeoutMs);
  });
  // The races below subscribe to the deadline, so this only silences
  // the rejection if the work wins first.
  deadline.catch(() => {});
  try {
    if (options.auth !== 'none') {
      const token = await Promise.race([
        options.getIdToken ? options.getIdToken() : getIdToken(),
        deadline,
      ]);
      headers['Authorization'] = `Bearer ${token}`;
    }
    const signal =
      typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    const res = (await Promise.race([
      fetchImpl(path, {
        method: options.method ?? 'GET',
        headers,
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        ...(signal ? { signal } : {}),
      }),
      deadline,
    ])) as Response;
    let payload: Record<string, unknown> | null = null;
    try {
      payload = (await res.json()) as Record<string, unknown>;
    } catch {
      payload = null;
    }
    if (!res.ok) {
      const message =
        payload && typeof payload.error === 'string'
          ? payload.error
          : (options.defaultError ?? 'تعذر إتمام العملية حالياً.');
      throw new ApiError(res.status, message, payload ?? undefined);
    }
    return payload ?? {};
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface PollerOptions {
  intervalMs: number;
  onError?: (error: Error) => void;
  // Called once when 3 consecutive ticks fail (and again on each
  // further failure while the streak continues — the caller shows
  // one quiet error state with a manual retry button, §7.2.3).
  onQuietError?: (error: Error) => void;
  // Maximum interval after 429 back-off (default 60 s, §7.2.2).
  maxIntervalMs?: number;
  // Msgload fix: also back off on ordinary failures (network/timeout/
  // 5xx), not only 429 — a dead 2G+VPN link must not be hammered
  // every base interval, and each retry gets more room to land.
  backoffOnError?: boolean;
}

// §7.2 polling discipline, shared by every subscribe* wrapper:
// - tick immediately, then on a timer;
// - pause while the tab is hidden; on visible, tick immediately once;
// - 429 doubles the delay (5 s → 10 s → 20 s → 40 s → cap 60 s),
//   reset to the base interval on success;
// - a failed tick keeps the last good data (the tick itself simply
//   does not call its onData) and reports via onError; after 3
//   consecutive failures onQuietError fires.
export function createPoller(
  tick: () => Promise<void>,
  options: PollerOptions
): () => void {
  const baseMs = Math.max(1000, options.intervalMs);
  const maxMs = options.maxIntervalMs ?? 60_000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delayMs = baseMs;
  let consecutiveFailures = 0;
  let running = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = () => {
    clearTimer();
    if (stopped) return;
    timer = setTimeout(() => void run(), delayMs);
  };

  const run = async (): Promise<void> => {
    clearTimer();
    if (stopped) return;
    // N2 (fix round D1-1.0.1): a tick in flight must never double-fire
    // — a visibility return while a tick is running is a no-op; the
    // in-flight tick re-arms the timer when it finishes.
    if (running) return;
    if (typeof document !== 'undefined' && document.hidden) {
      schedule();
      return;
    }
    running = true;
    try {
      await tick();
      consecutiveFailures = 0;
      delayMs = baseMs;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      consecutiveFailures += 1;
      if (err instanceof ApiError && err.status === 429) {
        delayMs = Math.min(maxMs, delayMs * 2);
      } else if (options.backoffOnError) {
        delayMs = Math.min(
          maxMs,
          baseMs * 2 ** Math.min(consecutiveFailures - 1, 4)
        );
      }
      if (options.onError) options.onError(error);
      if (consecutiveFailures >= 3 && options.onQuietError) {
        options.onQuietError(error);
      }
    } finally {
      running = false;
    }
    schedule();
  };

  const onVisibility = () => {
    if (typeof document === 'undefined' || document.hidden || stopped) return;
    // Visible again: poll immediately once (§7.2.1).
    void run();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }
  void run();

  return () => {
    stopped = true;
    clearTimer();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
  };
}
