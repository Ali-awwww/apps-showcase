// Join fix + developer reports tab:
// 1. Client submitJoinRequest handles the server's kind:'joined'
//    answer for an already-approved member (approved session saved,
//    no throw) instead of demanding a requestId.
// 2. Server cleans the caller's own stale pending join request once
//    they are in (approved-member answer and direct code join),
//    never touching anyone else's request.
// 3. GET /api/dev/reports logic (getDevReports): developer-only, all
//    rooms aggregated newest-first with total, reporter uid never
//    returned, reported message text/sender attached.
// 4. A new report pushes to the developer's own subscriptions only.
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { getDevReports } from '../functions/api/_lib/dev-api';
import {
  listJoinRequests,
  submitJoinRequest,
  submitRoomReport,
} from '../functions/api/_lib/rooms-api';
import { makeFakeKv } from './helpers/chatapi-fake';

const SCHEMA = [
  '0001_init',
  '0002_messages_version',
  '0004_push_subscriptions',
  '0006_room_reports',
  '0009_member_type_media_duration',
]
  .map((m) =>
    readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8')
  )
  .join('\n');

const NOW = 1780000000000;
const ROOM = 'room1';
const CODE = '12345678';
const P256DH =
  'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';

function verifyIdToken(t: string): Promise<string | null> {
  const map: Record<string, string> = {
    'id-uid1': 'uid1',
    'id-uid2': 'uid2',
    'id-uid3': 'uid3',
    'id-uid9': 'uid9',
  };
  return Promise.resolve(map[t] ?? null);
}
const auth = (uid: string) => `Bearer id-${uid}`;

async function makeWorld() {
  const d1 = createSqliteD1(SCHEMA);
  const store = new D1ChatStore(d1);
  const run = async (sql: string, ...params: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...params).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('developer', ?, 1000)",
    JSON.stringify({ uid: 'uid9' })
  );
  for (const [uid, name, dev] of [
    ['uid1', 'alice', 0],
    ['uid2', 'bob', 0],
    ['uid3', 'charlie', 0],
    ['uid9', 'developer', 1],
  ] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
      uid,
      name,
      name,
      name,
      dev
    );
  }
  await run(
    "INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, created_at, updated_at) VALUES ('room1', 'Room One', ?, 'tok1', 'uid1', 1000, 1000)",
    CODE
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m1', 'room1', 'Alice', 'approved', ?, 1, 'uid1', 'p1', 1000, 1000)",
    CODE
  );
  await run(
    "INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES ('m2', 'room1', 'Bob', 'approved', ?, 0, 'uid2', 'p2', 1000, 1000)",
    CODE
  );
  const deps: any = { store, kv: makeFakeKv().kv, nowMs: NOW, verifyIdToken };
  return { d1, store, deps, run };
}

describe('server — stale pending cleanup on joined answers', () => {
  test('approved member + code-less submit → joined, own pending deleted, others kept', async () => {
    const w = await makeWorld();
    await w.store.createJoinRequest(ROOM, 'req-bob', {
      name: 'Bob', roomCode: '', uid: 'uid2', createdAt: new Date(2000),
    });
    await w.store.createJoinRequest(ROOM, 'req-charlie', {
      name: 'Charlie', roomCode: '', uid: 'uid3', createdAt: new Date(2000),
    });
    const res = await submitJoinRequest(
      {}, ROOM, { name: 'Bob' }, auth('uid2'), w.deps
    );
    expect(res.status).toBe(200);
    expect((res.payload as any).kind).toBe('joined');
    expect((res.payload as any).memberId).toBe('m2');
    const list = await listJoinRequests({}, ROOM, auth('uid1'), w.deps);
    const ids = ((list.payload as any).requests as any[]).map((r) => r.id);
    expect(ids).toEqual(['req-charlie']);
  });

  test('direct code join after a pending request → joined, pending deleted', async () => {
    const w = await makeWorld();
    await w.store.createJoinRequest(ROOM, 'req-charlie', {
      name: 'Charlie', roomCode: '', uid: 'uid3', createdAt: new Date(2000),
    });
    const res = await submitJoinRequest(
      {}, ROOM, { name: 'Charlie', roomCode: CODE }, auth('uid3'), w.deps
    );
    expect(res.status).toBe(201);
    expect((res.payload as any).kind).toBe('joined');
    const list = await listJoinRequests({}, ROOM, auth('uid1'), w.deps);
    expect((list.payload as any).requests).toEqual([]);
  });
});

describe('developer reports — list + notify', () => {
  async function seedMessage(w: Awaited<ReturnType<typeof makeWorld>>) {
    await w.run(
      "INSERT INTO room_messages (message_id, room_id, room_code, member_id, sender_uid, sender_name, text, ts) VALUES ('msg1', 'room1', '12345678', 'm2', 'uid2', 'Bob', 'رسالة مسيئة', 3000)"
    );
  }

  test('new report pushes to developer subscription only; dev list aggregates without reporter uid', async () => {
    const w = await makeWorld();
    await seedMessage(w);
    await w.store.upsertPushSubscription(
      { endpoint: 'https://fcm.googleapis.com/fcm/send/dev', uid: 'uid9', p256dh: P256DH, auth: AUTH },
      1000
    );
    await w.store.upsertPushSubscription(
      { endpoint: 'https://fcm.googleapis.com/fcm/send/bob', uid: 'uid2', p256dh: P256DH, auth: AUTH },
      1000
    );
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const calls: string[] = [];
    const deliverFetch = (async (url: string) => {
      calls.push(url);
      return { status: 201 };
    }) as unknown as typeof fetch;

    const res = await submitRoomReport(
      { VAPID_PRIVATE_KEY: JSON.stringify(jwk) },
      ROOM,
      { messageId: 'msg1', reason: 'abuse', details: 'شتائم' },
      auth('uid1'),
      { ...w.deps, deliverFetch }
    );
    expect(res.status).toBe(201);
    expect(calls).toEqual(['https://fcm.googleapis.com/fcm/send/dev']);

    const dev = await getDevReports({}, auth('uid9'), w.deps);
    expect(dev.status).toBe(200);
    expect((dev.payload as any).total).toBe(1);
    const row = (dev.payload as any).reports[0];
    expect(row.roomId).toBe(ROOM);
    expect(row.roomName).toBe('Room One');
    expect(row.reason).toBe('abuse');
    expect(row.details).toBe('شتائم');
    expect(row.reporterName).toBe('Alice');
    expect(row.message).toEqual({ senderName: 'Bob', text: 'رسالة مسيئة' });
    expect('reporterUid' in row).toBe(false);
    expect(JSON.stringify(dev.payload)).not.toContain('uid1');

    const nonDev = await getDevReports({}, auth('uid2'), w.deps);
    expect(nonDev.status).toBe(403);
    const anon = await getDevReports({}, null, w.deps);
    expect(anon.status).toBe(401);
  });

  test('report still succeeds when developer has no subscription', async () => {
    const w = await makeWorld();
    await seedMessage(w);
    const res = await submitRoomReport(
      {}, ROOM, { messageId: 'msg1', reason: 'spam' }, auth('uid1'), w.deps
    );
    expect(res.status).toBe(201);
    const dev = await getDevReports({}, auth('uid9'), w.deps);
    expect((dev.payload as any).total).toBe(1);
  });
});

// --- client submitJoinRequest kind:'joined' --------------------------
const realFirebase: Record<string, unknown> = {
  ...(await import('../src/lib/firebase')),
};
const fakeAuth = {
  currentUser: {
    uid: 'uid2',
    getIdToken: async () => 'test-id-token',
  },
  authStateReady: async () => {},
};
mock.module('../src/lib/firebase', () => ({ auth: fakeAuth, db: {} }));
const { submitJoinRequest: submitJoinRequestClient, getVisitorSessionForRoom } =
  await import('../src/services/rooms');
afterAll(() => {
  mock.module('../src/lib/firebase', () => realFirebase);
});

const lsStore = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => lsStore.get(k) ?? null,
    setItem: (k: string, v: string) => {
      lsStore.set(k, v);
    },
    removeItem: (k: string) => {
      lsStore.delete(k);
    },
  },
};

describe('client — submitJoinRequest handles kind joined', () => {
  test('joined answer returns member + saves approved session', async () => {
    lsStore.clear();
    const originalFetch = globalThis.fetch;
    (globalThis as unknown as { fetch: typeof fetch }).fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        kind: 'joined',
        memberId: 'm2',
        room: { id: 'room1', name: 'Room One' },
      }),
    })) as unknown as typeof fetch;
    try {
      const result = await submitJoinRequestClient('room1', 'Bob');
      expect(result).toEqual({
        kind: 'joined',
        memberId: 'm2',
        room: { id: 'room1', name: 'Room One' },
      });
      const session = getVisitorSessionForRoom('room1');
      expect(session?.status).toBe('approved');
      expect(session?.memberId).toBe('m2');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('source pins — RoomPage unlock + reports tab', () => {
  test('RoomPage unlocks on joined; DeveloperPage has البلاغات tab with badge', () => {
    const roomPage = readFileSync(
      new URL('../src/pages/RoomPage.tsx', import.meta.url),
      'utf-8'
    );
    expect(roomPage).toContain("result.kind === 'joined'");
    const devPage = readFileSync(
      new URL('../src/pages/DeveloperPage.tsx', import.meta.url),
      'utf-8'
    );
    expect(devPage).toContain('البلاغات');
    expect(devPage).toContain('reportsData.total');
    const sw = readFileSync(
      new URL('../public/sw.js', import.meta.url),
      'utf-8'
    );
    expect(sw).toContain("data.kind === 'room-report'");
  });
});
