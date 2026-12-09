// SECFIX-1 FIX-1 — server-side room-code attempt limiting (F1 narrowed).
// RED-first: 10 failed attempts per room per IP per 15 minutes lock the
// gate out; the lockout refuses even a correct code (the client checks
// BEFORE verifying); the counter resets after the window; a success
// clears it; a KV failure is FAIL-CLOSED (503, allowed:false).
import {
  ROOM_ATTEMPT_LOCKOUT_MESSAGE,
  ROOM_ATTEMPT_MAX_FAILURES,
  ROOM_ATTEMPT_WINDOW_MS,
  checkRoomAttemptLimit,
  onRequestPost,
  recordRoomAttempt,
} from '../functions/api/room-attempt';
import {
  ROOM_ATTEMPT_LOCKOUT_MESSAGE as CLIENT_LOCKOUT_MESSAGE,
  checkRoomAttempt,
  recordRoomAttempt as recordRoomAttemptClient,
} from '../src/services/room-attempt';

type KvStore = Map<string, string>;

function makeKv(store: KvStore = new Map(), throwOn?: 'get' | 'put') {
  return {
    get: async (key: string): Promise<string | null> => {
      if (throwOn === 'get') throw new Error('KV down');
      return store.get(key) ?? null;
    },
    put: async (key: string, value: string): Promise<void> => {
      if (throwOn === 'put') throw new Error('KV down');
      store.set(key, value);
    },
    delete: async (key: string): Promise<void> => {
      store.delete(key);
    },
  };
}

function postContext(body: unknown, ip = '203.0.113.7', kv?: unknown) {
  return {
    request: new Request('https://apps-showcase.pages.dev/api/room-attempt', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': ip,
      },
      body: JSON.stringify(body),
    }),
    env: { VISITS_KV: kv },
  };
}

describe('SECFIX-1 FIX-1 — room attempt limit (pure logic)', () => {
  test('constants: 10 failures per 15 minutes', () => {
    expect(ROOM_ATTEMPT_MAX_FAILURES).toBe(10);
    expect(ROOM_ATTEMPT_WINDOW_MS).toBe(15 * 60 * 1000);
  });

  test('fresh room+IP is allowed with 10 remaining', async () => {
    const kv = makeKv();
    const state = await checkRoomAttemptLimit(kv, 'room-1', '203.0.113.7', 1000);
    expect(state.allowed).toBe(true);
    expect(state.remaining).toBe(10);
  });

  test('10 failures lock the gate; the 11th check is still refused', async () => {
    const kv = makeKv();
    for (let i = 0; i < 10; i++) {
      await recordRoomAttempt(kv, 'room-1', '203.0.113.7', 'failure', 1000 + i);
    }
    const state = await checkRoomAttemptLimit(kv, 'room-1', '203.0.113.7', 2000);
    expect(state.allowed).toBe(false);
    expect(state.remaining).toBe(0);
    expect(state.retryAfterMs).toBeGreaterThan(0);
  });

  test('a correct code during lockout is still refused (check precedes verify)', async () => {
    const kv = makeKv();
    for (let i = 0; i < 10; i++) {
      await recordRoomAttempt(kv, 'room-1', '203.0.113.7', 'failure', 1000);
    }
    // The gate check knows nothing about the code being tried — it
    // refuses during lockout, so a correct code never reaches verify.
    const state = await checkRoomAttemptLimit(kv, 'room-1', '203.0.113.7', 2000);
    expect(state.allowed).toBe(false);
  });

  test('counter resets after the 15-minute window', async () => {
    const kv = makeKv();
    for (let i = 0; i < 10; i++) {
      await recordRoomAttempt(kv, 'room-1', '203.0.113.7', 'failure', 1000);
    }
    const state = await checkRoomAttemptLimit(
      kv,
      'room-1',
      '203.0.113.7',
      1000 + ROOM_ATTEMPT_WINDOW_MS + 1000
    );
    expect(state.allowed).toBe(true);
    expect(state.remaining).toBe(10);
  });

  test('a success clears the failure counter', async () => {
    const kv = makeKv();
    for (let i = 0; i < 5; i++) {
      await recordRoomAttempt(kv, 'room-1', '203.0.113.7', 'failure', 1000);
    }
    await recordRoomAttempt(kv, 'room-1', '203.0.113.7', 'success', 2000);
    const state = await checkRoomAttemptLimit(kv, 'room-1', '203.0.113.7', 3000);
    expect(state.remaining).toBe(10);
  });

  test('another room and another IP are not locked', async () => {
    const kv = makeKv();
    for (let i = 0; i < 10; i++) {
      await recordRoomAttempt(kv, 'room-1', '203.0.113.7', 'failure', 1000);
    }
    expect(
      (await checkRoomAttemptLimit(kv, 'room-2', '203.0.113.7', 2000)).allowed
    ).toBe(true);
    expect(
      (await checkRoomAttemptLimit(kv, 'room-1', '198.51.100.9', 2000)).allowed
    ).toBe(true);
  });

  test('failures past the window start a fresh window instead of extending the lockout', async () => {
    const kv = makeKv();
    for (let i = 0; i < 10; i++) {
      await recordRoomAttempt(kv, 'room-1', '203.0.113.7', 'failure', 1000);
    }
    // First failure after expiry opens a NEW window with 1 failure.
    await recordRoomAttempt(
      kv,
      'room-1',
      '203.0.113.7',
      'failure',
      1000 + ROOM_ATTEMPT_WINDOW_MS + 1000
    );
    const state = await checkRoomAttemptLimit(
      kv,
      'room-1',
      '203.0.113.7',
      1000 + ROOM_ATTEMPT_WINDOW_MS + 2000
    );
    expect(state.allowed).toBe(true);
    expect(state.remaining).toBe(9);
  });
});

describe('SECFIX-1 FIX-1 — room attempt limit (HTTP handler)', () => {
  test('POST check → allowed; POST failure ×10 → check returns 429 allowed:false', async () => {
    const kv = makeKv();
    const first = await onRequestPost(postContext({ roomId: 'room-1', action: 'check' }, '203.0.113.7', kv));
    expect(first.status).toBe(200);
    expect((await first.json() as { allowed: boolean }).allowed).toBe(true);
    for (let i = 0; i < 10; i++) {
      const r = await onRequestPost(
        postContext({ roomId: 'room-1', action: 'failure' }, '203.0.113.7', kv)
      );
      expect(r.status).toBe(200);
    }
    const locked = await onRequestPost(
      postContext({ roomId: 'room-1', action: 'check' }, '203.0.113.7', kv)
    );
    expect(locked.status).toBe(429);
    const lockedBody = (await locked.json()) as { allowed: boolean; retryAfterMs: number };
    expect(lockedBody.allowed).toBe(false);
    expect(lockedBody.retryAfterMs).toBeGreaterThan(0);
  });

  test('POST success clears the counter via the handler', async () => {
    const kv = makeKv();
    for (let i = 0; i < 4; i++) {
      await onRequestPost(postContext({ roomId: 'room-1', action: 'failure' }, '203.0.113.7', kv));
    }
    await onRequestPost(postContext({ roomId: 'room-1', action: 'success' }, '203.0.113.7', kv));
    const checked = await onRequestPost(
      postContext({ roomId: 'room-1', action: 'check' }, '203.0.113.7', kv)
    );
    expect(((await checked.json()) as { remaining: number }).remaining).toBe(10);
  });

  test('invalid roomId → 400; invalid action → 400', async () => {
    const kv = makeKv();
    const badRoom = await onRequestPost(
      postContext({ roomId: 'room/../x', action: 'check' }, '203.0.113.7', kv)
    );
    expect(badRoom.status).toBe(400);
    const badAction = await onRequestPost(
      postContext({ roomId: 'room-1', action: 'nope' }, '203.0.113.7', kv)
    );
    expect(badAction.status).toBe(400);
  });

  test('KV failure is FAIL-CLOSED: 503 with allowed:false', async () => {
    const kv = makeKv(new Map(), 'get');
    const res = await onRequestPost(
      postContext({ roomId: 'room-1', action: 'check' }, '203.0.113.7', kv)
    );
    expect(res.status).toBe(503);
    expect(((await res.json()) as { allowed: boolean }).allowed).toBe(false);
  });

  test('no KV binding at all is FAIL-CLOSED too', async () => {
    const res = await onRequestPost(
      postContext({ roomId: 'room-1', action: 'check' }, '203.0.113.7', undefined)
    );
    expect(res.status).toBe(503);
    expect(((await res.json()) as { allowed: boolean }).allowed).toBe(false);
  });

  test('the lockout message is the same string on server and client', () => {
    expect(ROOM_ATTEMPT_LOCKOUT_MESSAGE).toBe(
      'تم تجاوز عدد المحاولات المسموح. حاول لاحقاً.'
    );
    expect(CLIENT_LOCKOUT_MESSAGE).toBe(ROOM_ATTEMPT_LOCKOUT_MESSAGE);
  });
});

describe('SECFIX-1 FIX-1 — room attempt limit (client helper)', () => {
  test('check honours an explicit lockout response', async () => {
    const fetchStub = async () =>
      new Response(
        JSON.stringify({ ok: true, allowed: false, remaining: 0, retryAfterMs: 60000 }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    const state = await checkRoomAttempt(
      'room-1',
      fetchStub as unknown as typeof fetch
    );
    expect(state.allowed).toBe(false);
    expect(state.retryAfterMs).toBe(60000);
  });

  test('an unreachable endpoint fails OPEN (static copy has no Functions) — never blocks entry', async () => {
    const fetchStub = async () => {
      throw new Error('fetch failed');
    };
    const state = await checkRoomAttempt(
      'room-1',
      fetchStub as unknown as typeof fetch
    );
    expect(state.allowed).toBe(true);
    expect(state.degraded).toBe(true);
  });

  test('a non-JSON answer (SPA HTML on the static copy) fails OPEN too', async () => {
    const fetchStub = async () =>
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    const state = await checkRoomAttempt(
      'room-1',
      fetchStub as unknown as typeof fetch
    );
    expect(state.allowed).toBe(true);
    expect(state.degraded).toBe(true);
  });

  test('record swallows transport errors — recording must never block the user', async () => {
    const fetchStub = async () => {
      throw new Error('fetch failed');
    };
    // Awaiting is the assertion: a throw here fails the test.
    await recordRoomAttemptClient(
      'room-1',
      'failure',
      fetchStub as unknown as typeof fetch
    );
  });
});
