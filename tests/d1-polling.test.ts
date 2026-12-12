// SPEC-D1-1.0.0 §7.2/§11 — polling discipline tests (fix round D1-1.0.1):
// createPoller fake-timer behaviour, the B1 cursor-400 recovery, and
// the B2 version tick riding the 5 s message tick. No live Firestore,
// no live D1 — a stateful fake fetch stands in for the API.
import { describe, expect, test } from 'bun:test';
// Bun 1.4 exports `jest` from 'bun:test' at runtime (fake timers) but
// its bundled types omit it — import it past the type checker.
// @ts-ignore — runtime-only export, no type declaration in Bun 1.4
import { jest } from 'bun:test';
import { ApiError, createPoller } from '../src/services/apiClient';
import { fetchRoomMessagesPage } from '../src/services/roomMessagesApi';
import {
  getRoomVersion,
  subscribeCreatorRoomState,
  subscribeRoomMessages,
  type RoomVersion,
} from '../src/services/rooms';

type FakeResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<Record<string, unknown>>;
};

function makeRoomServer() {
  const state = {
    messages: [
      { id: 'm1', senderName: 'Alice', memberId: 'mm1', text: 'one', ts: '2026-12-10T10:00:00.000Z' },
      { id: 'm2', senderName: 'Bob', memberId: 'mm2', text: 'two', ts: '2026-12-10T10:01:00.000Z' },
    ],
    membersVersion: 3,
    // F-QA2-1: the fake version endpoint reports it like the real one.
    messagesVersion: 2,
    members: [
      { id: 'mm1', name: 'Alice', status: 'approved', roomCode: '12345678', isCreator: true, createdAt: '2026-12-10T10:00:00.000Z', updatedAt: '2026-12-10T10:00:00.000Z' },
      { id: 'mm2', name: 'Bob', status: 'approved', roomCode: '12345678', isCreator: false, createdAt: '2026-12-10T10:00:00.000Z', updatedAt: '2026-12-10T10:00:00.000Z' },
    ],
    calls: { messages: 0, version: 0, members: 0, joinRequests: 0 },
    // When set, the next call to that endpoint answers with this status.
    failVersionWith: null as null | { status: number; error: string },
    failMessagesWith: null as null | { status: number; error: string },
  };
  const respond = (status: number, body: Record<string, unknown>): FakeResponse => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
  const fetchImpl = (async (input: string) => {
    const url = new URL(input, 'https://test.invalid');
    if (url.pathname === '/api/room-messages') {
      state.calls.messages += 1;
      if (state.failMessagesWith) {
        const f = state.failMessagesWith;
        state.failMessagesWith = null;
        return respond(f.status, { ok: false, error: f.error });
      }
      const after = url.searchParams.get('after');
      if (after && !state.messages.some((m) => m.id === after)) {
        return respond(400, { ok: false, error: 'مؤشر الترقيم غير موجود.' });
      }
      const limit = Number(url.searchParams.get('limit') ?? '50');
      const start = after
        ? state.messages.findIndex((m) => m.id === after) + 1
        : 0;
      const page = state.messages.slice(start, start + limit);
      return respond(200, {
        ok: true,
        roomId: 'room1',
        roomName: 'Room One',
        messages: page.map((m) => ({ ...m, mentions: [] })),
        hasMore: start + page.length < state.messages.length,
        nextCursor: page.length > 0 ? page[page.length - 1].id : null,
      });
    }
    if (url.pathname === '/api/rooms/room1/version') {
      state.calls.version += 1;
      if (state.failVersionWith) {
        const f = state.failVersionWith;
        state.failVersionWith = null;
        return respond(f.status, { ok: false, error: f.error });
      }
      const latest = state.messages[state.messages.length - 1];
      return respond(200, {
        ok: true,
        roomId: 'room1',
        membersVersion: state.membersVersion,
        messagesVersion: state.messagesVersion,
        latestMessageId: latest ? latest.id : null,
        latestMessageTs: latest ? latest.ts : null,
      });
    }
    if (url.pathname === '/api/rooms/room1/members') {
      state.calls.members += 1;
      return respond(200, { ok: true, members: state.members });
    }
    if (url.pathname === '/api/rooms/room1/join-requests') {
      state.calls.joinRequests += 1;
      return respond(200, { ok: true, requests: [], decisions: [], history: [] });
    }
    return respond(404, { ok: false, error: 'not found' });
  }) as unknown as typeof fetch;
  const apiDeps = { fetchImpl, getIdToken: async () => 'id-uid1' };
  const msgDeps = { fetchImpl, authToken: async () => 'id-uid1' };
  return { state, fetchImpl, apiDeps, msgDeps };
}

// Flush the microtasks a poller tick awaits (fetch promises) while the
// fake timers control the clock. Bun 1.4 has no
// advanceTimersByTimeAsync, so the clock is stepped synchronously and
// the promise chain is drained with plain microtask turns (which fake
// timers do not touch).
async function drain(): Promise<void> {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

async function flush(): Promise<void> {
  await drain();
}

async function advance(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms);
  await drain();
}

function stubDocument(hidden: boolean) {
  const listeners = new Map<string, Array<() => void>>();
  const doc: any = {
    hidden,
    addEventListener: (type: string, fn: () => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener: (type: string, fn: () => void) => {
      const list = listeners.get(type) ?? [];
      listeners.set(
        type,
        list.filter((f) => f !== fn)
      );
    },
  };
  const prev = (globalThis as any).document;
  (globalThis as any).document = doc;
  return {
    setHidden: (v: boolean) => {
      doc.hidden = v;
    },
    dispatch: (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    },
    restore: () => {
      if (prev === undefined) delete (globalThis as any).document;
      else (globalThis as any).document = prev;
    },
  };
}

describe('createPoller (SPEC-D1 §7.2)', () => {
  test('ticks immediately, then every 5 s', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      let ticks = 0;
      const stop = createPoller(
        async () => {
          ticks += 1;
        },
        { intervalMs: 5000 }
      );
      await flush();
      expect(ticks).toBe(1);
      await advance(5000);
      expect(ticks).toBe(2);
      await advance(10000);
      expect(ticks).toBe(4);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });

  test('pauses while the tab is hidden; ticks immediately on visible', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(true);
    try {
      let ticks = 0;
      const stop = createPoller(
        async () => {
          ticks += 1;
        },
        { intervalMs: 5000 }
      );
      await flush();
      // First run sees the hidden tab and schedules without ticking.
      expect(ticks).toBe(0);
      await advance(30000);
      expect(ticks).toBe(0);
      doc.setHidden(false);
      doc.dispatch('visibilitychange');
      await flush();
      expect(ticks).toBe(1);
      await advance(5000);
      expect(ticks).toBe(2);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });

  test('429 doubles the delay (cap 60 s); a success resets to the base', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const startedAt: number[] = [];
      let failuresLeft = 5;
      const stop = createPoller(
        async () => {
          startedAt.push(Date.now());
          if (failuresLeft > 0) {
            failuresLeft -= 1;
            throw new ApiError(429, 'فحص سريع جداً');
          }
        },
        { intervalMs: 5000 }
      );
      await flush();
      expect(startedAt).toHaveLength(1);
      // Delays after each 429: 10 s, 20 s, 40 s, 60 s (cap), 60 s.
      let expectedTicks = 1;
      for (const delay of [10000, 20000, 40000, 60000, 60000]) {
        await advance(delay);
        expectedTicks += 1;
        expect(startedAt).toHaveLength(expectedTicks);
      }
      expect(startedAt).toHaveLength(6);
      const gaps = startedAt.slice(1).map((t, i) => t - startedAt[i]);
      expect(gaps).toEqual([10000, 20000, 40000, 60000, 60000]);
      // The 6th tick succeeds: the next delay is back to the 5 s base.
      await advance(5000);
      expect(startedAt).toHaveLength(7);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });

  test('a failed tick keeps the last data; quiet error fires from the 3rd failure', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      let errors = 0;
      let quiet = 0;
      const stop = createPoller(
        async () => {
          throw new Error('offline');
        },
        {
          intervalMs: 5000,
          onError: () => {
            errors += 1;
          },
          onQuietError: () => {
            quiet += 1;
          },
        }
      );
      await flush();
      await advance(5000);
      await advance(5000);
      expect(errors).toBe(3);
      expect(quiet).toBe(1);
      await advance(5000);
      expect(errors).toBe(4);
      expect(quiet).toBe(2);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });

  test('no double tick when the tab becomes visible while a tick is in flight (N2)', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      let ticks = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const stop = createPoller(
        async () => {
          ticks += 1;
          await gate;
        },
        { intervalMs: 5000 }
      );
      await flush();
      expect(ticks).toBe(1);
      // Visibility returns while the first tick is still in flight:
      // no second tick may start until the first one finishes.
      doc.dispatch('visibilitychange');
      await flush();
      expect(ticks).toBe(1);
      release();
      await flush();
      expect(ticks).toBe(1);
      await advance(5000);
      expect(ticks).toBe(2);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });
});

describe('B1 — cursor-400 recovery (SPEC-D1 §7.2.5)', () => {
  test('fetchRoomMessagesPage throws ApiError carrying the HTTP status', async () => {
    const { msgDeps, state } = makeRoomServer();
    state.failMessagesWith = { status: 400, error: 'مؤشر الترقيم غير موجود.' };
    let caught: unknown = null;
    try {
      await fetchRoomMessagesPage('room1', {}, msgDeps);
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof ApiError).toBe(true);
    expect((caught as ApiError).status).toBe(400);
    expect((caught as Error).message).toBe('مؤشر الترقيم غير موجود.');
  });

  test('deleting the newest message recovers on the next tick (full first page)', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const { state, msgDeps } = makeRoomServer();
      const seen: string[][] = [];
      const errors: Error[] = [];
      const stop = subscribeRoomMessages(
        'room1',
        '12345678',
        (list) => {
          seen.push(list.map((m) => m.id));
        },
        (err) => {
          errors.push(err);
        },
        { deps: msgDeps }
      );
      await flush();
      expect(seen).toEqual([['m1', 'm2']]);
      // Another member (or the developer) deletes the newest message.
      state.messages = state.messages.filter((m) => m.id !== 'm2');
      await advance(5000);
      // The tick hit the dead cursor (400), fell back to a full first
      // page, and delivered the surviving history — no stuck poll, no
      // quiet error.
      expect(seen).toEqual([
        ['m1', 'm2'],
        ['m1'],
      ]);
      expect(errors).toEqual([]);
      // The next tick resumes normal cursor polling from m1.
      await advance(5000);
      expect(seen).toEqual([
        ['m1', 'm2'],
        ['m1'],
      ]);
      expect(errors).toEqual([]);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });
});

describe('B2 — version tick on the 5 s message tick (SPEC-D1 §7.1)', () => {
  test('subscribeRoomMessages polls /version on the same tick', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const { state, msgDeps } = makeRoomServer();
      const versions: RoomVersion[] = [];
      const stop = subscribeRoomMessages(
        'room1',
        '12345678',
        () => undefined,
        undefined,
        {
          deps: msgDeps,
          onVersion: (v) => {
            versions.push(v);
          },
        }
      );
      await flush();
      expect(state.calls.version).toBe(1);
      expect(versions).toEqual([
        { roomId: 'room1', membersVersion: 3, messagesVersion: 2, latestMessageId: 'm2', latestMessageTs: '2026-12-10T10:01:00.000Z', typing: [], chatMode: 'normal', vipSpeakers: [], vipUntil: null, taskSourceUid: null, memberMessageLimits: {}, memberLimitExemptUids: [], myPendingTaskCount: 0 },
      ]);
      await advance(5000);
      expect(state.calls.version).toBe(2);
      expect(versions).toHaveLength(2);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });

  test('a version failure never stalls message polling', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const { state, msgDeps } = makeRoomServer();
      state.failVersionWith = { status: 500, error: 'تعذر تحميل نسخة الغرفة حالياً.' };
      const seen: string[][] = [];
      const errors: Error[] = [];
      const stop = subscribeRoomMessages(
        'room1',
        '12345678',
        (list) => {
          seen.push(list.map((m) => m.id));
        },
        (err) => {
          errors.push(err);
        },
        { deps: msgDeps, onVersion: () => undefined }
      );
      await flush();
      expect(seen).toEqual([['m1', 'm2']]);
      expect(errors).toEqual([]);
      // A new message still arrives on the next tick despite the dead
      // version endpoint.
      state.messages = [
        ...state.messages,
        { id: 'm3', senderName: 'Alice', memberId: 'mm1', text: 'three', ts: '2026-12-10T10:02:00.000Z' },
      ];
      await advance(5000);
      expect(seen).toEqual([
        ['m1', 'm2'],
        ['m1', 'm2', 'm3'],
      ]);
      expect(errors).toEqual([]);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });

  test('getRoomVersion returns the version record', async () => {
    const { apiDeps } = makeRoomServer();
    const version = await getRoomVersion('room1', apiDeps);
    expect(version).toEqual({
      roomId: 'room1',
      membersVersion: 3,
      messagesVersion: 2,
      latestMessageId: 'm2',
      latestMessageTs: '2026-12-10T10:01:00.000Z',
      typing: [],
      chatMode: 'normal',
      vipSpeakers: [],
      vipUntil: null,
      taskSourceUid: null,
      memberMessageLimits: {},
      memberLimitExemptUids: [],
      myPendingTaskCount: 0,
    });
  });

  test('creator state re-fetches members only when membersVersion changes', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const { state, apiDeps } = makeRoomServer();
      let states = 0;
      const stop = subscribeCreatorRoomState(
        'room1',
        '12345678',
        () => {
          states += 1;
        },
        undefined,
        { deps: apiDeps }
      );
      await flush();
      expect(states).toBe(1);
      expect(state.calls.joinRequests).toBe(1);
      expect(state.calls.members).toBe(1);
      // 10 s later, same version: requests refresh, members do not.
      await advance(10000);
      expect(states).toBe(2);
      expect(state.calls.joinRequests).toBe(2);
      expect(state.calls.members).toBe(1);
      // A member joins (version bumps): the next tick re-fetches members.
      state.membersVersion = 4;
      await advance(10000);
      expect(states).toBe(3);
      expect(state.calls.joinRequests).toBe(3);
      expect(state.calls.members).toBe(2);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });
});
