// B1-R (QA-D1-1.0.1) + F-QA2-1 — delete recovery through the REAL
// server path: the real read handler (with its KV `room-latest`
// fast path) + the real D1 store (bun:sqlite shim) + the real fake
// KV, driving the real client `subscribeRoomMessages`. The fix-round
// D1-1.0.1 regression test used a fake fetch with NO fast path, so
// it could not see the masking — this file models the fast path
// exactly, as QA prescribes. No live Firestore, no live D1.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
// Bun 1.4 exports `jest` from 'bun:test' at runtime (fake timers) but
// its bundled types omit it — import it past the type checker.
// @ts-ignore — runtime-only export, no type declaration in Bun 1.4
import { jest } from 'bun:test';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import {
  fetchRoomMessagesPage,
  handleDeleteMessage,
  handleEditMessage,
  handleSendMessage,
} from '../functions/api/_lib/room-messages';
import { getRoomVersion } from '../functions/api/_lib/rooms-api';
import { deleteDevMessage } from '../functions/api/_lib/dev-api';
import { makeFakeKv } from './helpers/chatapi-fake';
import { subscribeRoomMessages, type RoomVersion } from '../src/services/rooms';

// F-QA2-1 (fix round D1-1.0.2): the local DB mirrors the migrated
// production schema — 0001 plus the 0002 messages_version column,
// plus 0005 (SPEC-TYPING-1.0.0 §7.8: presence.typing_until —
// getRoomVersion now reads the presence rows).
const SCHEMA = readFileSync(
  new URL('../migrations/0001_init.sql', import.meta.url),
  'utf-8'
) + readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8')
  + readFileSync(new URL('../migrations/0005_typing_until.sql', import.meta.url), 'utf-8');

const ROOM = 'room1';

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1',
    'id-uid2': 'uid2',
    'id-uid9': 'uid9',
  };
  return Promise.resolve(map[t] ?? null);
}

type FakeResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<Record<string, unknown>>;
};

async function makeWorld() {
  const d1 = createSqliteD1(SCHEMA);
  const run = async (sql: string, ...params: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...params).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify({ readApiEnabled: true, writeApiEnabled: true, webhooksEnabled: true })
  );
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('developer', ?, 1000)",
    JSON.stringify({ uid: 'uid9' })
  );
  for (const [uid, name, dev] of [
    ['uid1', 'alice', 0],
    ['uid2', 'bob', 0],
    ['uid9', 'dev', 1],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
      uid, name, name, name[0].toUpperCase() + name.slice(1), dev
    );
  }
  await run(
    "INSERT INTO rooms (room_id, name, description, code, creator_token, creator_uid, created_at, updated_at) VALUES ('room1', 'Room One', 'desc', '12345678', 'tok1', 'uid1', 1000, 1000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, creator_token, member_id, member_name, updated_at) VALUES ('uid1', 'room1', 'Room One', 'creator', '12345678', 'tok1', 'm1', 'Alice', 1000)"
  );
  await run(
    "INSERT INTO user_rooms (uid, room_id, room_name, role, room_code, member_id, member_name, updated_at) VALUES ('uid2', 'room1', 'Room One', 'member', '12345678', 'm2', 'Bob', 1000)"
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m1', 'room1', 'Alice', 'approved', '12345678', 1, 'uid1', 'initial_room_creation', 1000, 1000)"
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m2', 'room1', 'Bob', 'approved', '12345678', 0, 'uid2', 'p2', 1000, 1000)"
  );
  // m1 is the older message (Bob), m2 the newest (Alice, the room creator).
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, room_code, ts, via_api) VALUES ('m1', 'room1', 'Bob', 'm2', 'uid2', 'one', '12345678', 1000, 1)"
  );
  await run(
    "INSERT INTO room_messages (message_id, room_id, sender_name, member_id, sender_uid, text, room_code, ts, via_api) VALUES ('m2', 'room1', 'Alice', 'm1', 'uid1', 'two', '12345678', 2000, 1)"
  );
  const fakeKv = makeFakeKv();
  // The fast-path pointer names the newest message, as
  // afterMessageWritten writes it on send.
  await fakeKv.kv.put(
    `room-latest:${ROOM}`,
    JSON.stringify({ messageId: 'm2', ts: 2000 })
  );
  const store = new D1ChatStore(d1);
  const d1Env: any = {};
  // No nowMs: the handlers read Date.now(), which the fake timers
  // control — each 5 s tick is 5 s after the previous poll, so the
  // 2 s coarse read limit never fires on the poller.
  const d1Deps: any = { store, kv: fakeKv.kv, verifyIdToken };
  const respond = (status: number, body: Record<string, unknown>): FakeResponse => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
  // Transport adapter only: every route calls the REAL handler with
  // the REAL store + REAL KV. The client sees real HTTP semantics
  // (status + JSON body) and nothing else is faked.
  const fetchImpl = (async (input: string, init?: any) => {
    const url = new URL(input, 'https://test.invalid');
    const h = init?.headers;
    const auth =
      typeof h?.get === 'function'
        ? h.get('authorization')
        : (h?.Authorization ?? h?.authorization ?? null);
    if (url.pathname === '/api/room-messages') {
      const r = await fetchRoomMessagesPage(
        d1Env,
        {
          roomId: url.searchParams.get('roomId') ?? '',
          after: url.searchParams.get('after') ?? undefined,
          limit: url.searchParams.get('limit') !== null ? Number(url.searchParams.get('limit')) : undefined,
        },
        auth,
        d1Deps
      );
      return respond(r.status, r.payload as Record<string, unknown>);
    }
    if (url.pathname === `/api/rooms/${ROOM}/version`) {
      const r = await getRoomVersion(d1Env, ROOM, auth, d1Deps);
      return respond(r.status, r.payload as Record<string, unknown>);
    }
    return respond(404, { ok: false, error: 'not found' });
  }) as unknown as typeof fetch;
  const msgDeps = { fetchImpl, authToken: async () => 'id-uid1' };
  return { d1, store, kv: fakeKv.kv, d1Env, d1Deps, msgDeps };
}

// Same drain/stub shape as tests/d1-polling.test.ts (Bun 1.4 has no
// advanceTimersByTimeAsync) — but the pump is a REAL event-loop turn,
// not a microtask spin. The real read path hashes the caller with
// crypto.subtle (sha256Hex), whose completion is delivered through
// the event loop: under jest fake timers a tight
// `await Promise.resolve()` loop never yields to it, so the tick
// stalls forever (proven: sha256Hex unresolved after 2000 microtask
// turns). A MessageChannel round-trip forces a loop turn and the
// crypto completes. `flush()` runs a generous fixed number of pumps;
// `flushUntil` waits for a predicate (the tick's visible effect).
async function pumpLoop(): Promise<void> {
  await new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      ch.port2.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await pumpLoop();
}

async function flushUntil(pred: () => boolean, rounds = 200): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    if (pred()) return;
    await pumpLoop();
  }
}

async function advance(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms);
  await flush();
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
    restore: () => {
      if (prev === undefined) delete (globalThis as any).document;
      else (globalThis as any).document = prev;
    },
  };
}

describe('B1-R — delete-newest recovery through the real fast path', () => {
  test('deleting the newest message recovers on the next tick (quiet room, no new message)', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const w = await makeWorld();
      const seen: string[][] = [];
      const errors: Error[] = [];
      const stop = subscribeRoomMessages(
        ROOM,
        '12345678',
        (list) => {
          seen.push(list.map((m) => m.id));
        },
        (err) => {
          errors.push(err);
        },
        { deps: w.msgDeps }
      );
      await flushUntil(() => seen.length >= 1);
      expect(seen).toEqual([['m1', 'm2']]);
      // The room creator deletes the newest message; NO new message
      // is sent in between — the exact B1 scenario in a quiet room.
      const del = await handleDeleteMessage(
        w.d1Env,
        { roomId: ROOM, messageId: 'm2' },
        'Bearer id-uid1',
        w.d1Deps
      );
      expect(del.status).toBe(200);
      // The dead cursor must surface as a 400 on the real read path
      // (probed as a second member, so the 2 s coarse limit — keyed
      // per caller — cannot mask it).
      const probe = await fetchRoomMessagesPage(
        w.d1Env,
        { roomId: ROOM, after: 'm2', limit: 100 },
        'Bearer id-uid2',
        w.d1Deps
      );
      expect(probe.status).toBe(400);
      await advance(5000);
      await flushUntil(() => seen.length >= 2);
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

  test('deleting the newest message via the developer path recovers on the next tick', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const w = await makeWorld();
      const seen: string[][] = [];
      const errors: Error[] = [];
      const stop = subscribeRoomMessages(
        ROOM,
        '12345678',
        (list) => {
          seen.push(list.map((m) => m.id));
        },
        (err) => {
          errors.push(err);
        },
        { deps: w.msgDeps }
      );
      await flushUntil(() => seen.length >= 1);
      expect(seen).toEqual([['m1', 'm2']]);
      const del = await deleteDevMessage(
        w.d1Env,
        { roomId: ROOM, messageId: 'm2' },
        'Bearer id-uid9',
        w.d1Deps
      );
      expect(del.status).toBe(200);
      await advance(5000);
      await flushUntil(() => seen.length >= 2);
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

  test('deleting a non-newest message leaves the fast-path pointer alone', async () => {
    const w = await makeWorld();
    // Bob deletes his own older message.
    const del = await handleDeleteMessage(
      w.d1Env,
      { roomId: ROOM, messageId: 'm1' },
      'Bearer id-uid2',
      w.d1Deps
    );
    expect(del.status).toBe(200);
    // The pointer still names the surviving newest message, so the
    // fast path keeps working for polls that already have it.
    const raw = await w.kv.get(`room-latest:${ROOM}`);
    expect(raw).not.toBeNull();
    expect((JSON.parse(raw as string) as { messageId?: unknown }).messageId).toBe('m2');
    const poll = await fetchRoomMessagesPage(
      w.d1Env,
      { roomId: ROOM, after: 'm2', limit: 100 },
      'Bearer id-uid2',
      w.d1Deps
    );
    expect(poll.status).toBe(200);
    expect((poll.payload as any).messages).toEqual([]);
    const full = await fetchRoomMessagesPage(
      w.d1Env,
      { roomId: ROOM, limit: 100 },
      'Bearer id-uid1',
      w.d1Deps
    );
    expect(full.status).toBe(200);
    expect(((full.payload as any).messages as Array<{ id: string }>).map((m) => m.id)).toEqual(['m2']);
  });
});

describe('F-QA2-1 — messagesVersion: every message mutation bumps it, the client re-fetches', () => {
  async function messagesVersion(w: Awaited<ReturnType<typeof makeWorld>>): Promise<number> {
    const r = await getRoomVersion(w.d1Env, ROOM, 'Bearer id-uid1', w.d1Deps);
    expect(r.status).toBe(200);
    return (r.payload as any).messagesVersion;
  }

  test('send bumps messagesVersion (server)', async () => {
    const w = await makeWorld();
    expect(await messagesVersion(w)).toBe(0);
    const sent = await handleSendMessage(
      w.d1Env,
      { roomId: ROOM, text: 'three' },
      'Bearer id-uid1',
      w.d1Deps
    );
    expect(sent.status).toBe(201);
    expect(await messagesVersion(w)).toBe(1);
  });

  test('edit of an old message bumps messagesVersion (server)', async () => {
    const w = await makeWorld();
    expect(await messagesVersion(w)).toBe(0);
    const edited = await handleEditMessage(
      w.d1Env,
      { roomId: ROOM, messageId: 'm1', text: 'one edited' },
      'Bearer id-uid2',
      w.d1Deps
    );
    expect(edited.status).toBe(200);
    expect(await messagesVersion(w)).toBe(1);
  });

  test('delete of a non-newest message bumps messagesVersion (server)', async () => {
    const w = await makeWorld();
    expect(await messagesVersion(w)).toBe(0);
    const del = await handleDeleteMessage(
      w.d1Env,
      { roomId: ROOM, messageId: 'm1' },
      'Bearer id-uid2',
      w.d1Deps
    );
    expect(del.status).toBe(200);
    expect(await messagesVersion(w)).toBe(1);
  });

  test('delete of the newest message bumps messagesVersion too (server)', async () => {
    const w = await makeWorld();
    expect(await messagesVersion(w)).toBe(0);
    const del = await handleDeleteMessage(
      w.d1Env,
      { roomId: ROOM, messageId: 'm2' },
      'Bearer id-uid1',
      w.d1Deps
    );
    expect(del.status).toBe(200);
    expect(await messagesVersion(w)).toBe(1);
  });

  test('deleting a non-newest message removes the ghost on the next tick', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const w = await makeWorld();
      const seen: string[][] = [];
      const errors: Error[] = [];
      const versions: RoomVersion[] = [];
      const stop = subscribeRoomMessages(
        ROOM,
        '12345678',
        (list) => {
          seen.push(list.map((m) => m.id));
        },
        (err) => {
          errors.push(err);
        },
        {
          deps: w.msgDeps,
          onVersion: (v) => {
            versions.push(v);
          },
        }
      );
      await flushUntil(() => seen.length >= 1);
      expect(seen).toEqual([['m1', 'm2']]);
      expect(versions).toHaveLength(1);
      expect(versions[0].messagesVersion).toBe(0);
      // Bob deletes his own older message. The cursor (m2) is alive,
      // so the poll returns 200 with 0 new messages and no 400 — the
      // version bump is the only signal.
      const del = await handleDeleteMessage(
        w.d1Env,
        { roomId: ROOM, messageId: 'm1' },
        'Bearer id-uid2',
        w.d1Deps
      );
      expect(del.status).toBe(200);
      await advance(5000);
      await flushUntil(() => seen.length >= 2);
      expect(seen).toEqual([
        ['m1', 'm2'],
        ['m2'],
      ]);
      expect(errors).toEqual([]);
      expect(versions).toHaveLength(2);
      expect(versions[1].messagesVersion).toBe(1);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });

  test('editing an old message shows the new text on the next tick', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const w = await makeWorld();
      const seen: string[][] = [];
      const errors: Error[] = [];
      const stop = subscribeRoomMessages(
        ROOM,
        '12345678',
        (list) => {
          seen.push(list.map((m) => `${m.id}:${m.text}`));
        },
        (err) => {
          errors.push(err);
        },
        { deps: w.msgDeps, onVersion: () => undefined }
      );
      await flushUntil(() => seen.length >= 1);
      expect(seen).toEqual([['m1:one', 'm2:two']]);
      const edited = await handleEditMessage(
        w.d1Env,
        { roomId: ROOM, messageId: 'm1', text: 'one edited' },
        'Bearer id-uid2',
        w.d1Deps
      );
      expect(edited.status).toBe(200);
      await advance(5000);
      await flushUntil(() => seen.length >= 2);
      expect(seen).toEqual([
        ['m1:one', 'm2:two'],
        ['m1:one edited', 'm2:two'],
      ]);
      expect(errors).toEqual([]);
      stop();
    } finally {
      doc.restore();
      jest.useRealTimers();
    }
  });

  test('deleting the newest message with onVersion recovers exactly once (B1 + version agree)', async () => {
    jest.useFakeTimers();
    const doc = stubDocument(false);
    try {
      const w = await makeWorld();
      const seen: string[][] = [];
      const errors: Error[] = [];
      const versions: RoomVersion[] = [];
      const stop = subscribeRoomMessages(
        ROOM,
        '12345678',
        (list) => {
          seen.push(list.map((m) => m.id));
        },
        (err) => {
          errors.push(err);
        },
        {
          deps: w.msgDeps,
          onVersion: (v) => {
            versions.push(v);
          },
        }
      );
      await flushUntil(() => seen.length >= 1);
      expect(seen).toEqual([['m1', 'm2']]);
      // Newest-delete: the tick's poll 400s (B1 recovery) AND the
      // version bumped (F-QA2-1) — the two paths must agree on ONE
      // full re-fetch, not deliver the same list twice.
      const del = await handleDeleteMessage(
        w.d1Env,
        { roomId: ROOM, messageId: 'm2' },
        'Bearer id-uid1',
        w.d1Deps
      );
      expect(del.status).toBe(200);
      await advance(5000);
      await flushUntil(() => seen.length >= 2);
      expect(seen).toEqual([
        ['m1', 'm2'],
        ['m1'],
      ]);
      expect(errors).toEqual([]);
      expect(versions).toHaveLength(2);
      expect(versions[1].messagesVersion).toBe(1);
      // One more tick: no duplicate delivery, no further re-fetch.
      await advance(5000);
      await flush();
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
