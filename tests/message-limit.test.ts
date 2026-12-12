// Global daily message limit (Ali, 2026-12-12): one developer-set
// limit for every sender (default 2000), exempt accounts managed in
// the developer dashboard have no daily cap. 2 s interval and
// 20/minute burst unchanged (covered by existing suites).
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { getDevMessageLimit, updateDevMessageLimit } from '../functions/api/_lib/dev-api';
import { parseDailyMessageLimitConfig, resolveRoomDailyBudget } from '../functions/api/_lib/notify-guard';
import { handleSendMessage } from '../functions/api/_lib/room-messages';
import { updateRoomSettings } from '../functions/api/_lib/rooms-api';
import { makeFakeKv } from './helpers/chatapi-fake';

const NOW = 1780000000000;
const SCHEMA = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf-8'))
  .join('\n');

const FLAGS = {
  readApiEnabled: true,
  writeApiEnabled: true,
  webhooksEnabled: false,
  pushEnabled: false,
};

async function seed(limitConfig: Record<string, unknown> = {}) {
  const d1 = createSqliteD1(SCHEMA);
  const run = async (sql: string, ...p: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...p).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify({ ...FLAGS, ...limitConfig })
  );
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('developer', ?, 1000)",
    JSON.stringify({ uid: 'uid3' })
  );
  for (const [uid, dev] of [['uid1', 0], ['uid2', 0], ['uid3', 1]] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, is_developer, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1000, 1000)',
      uid, uid, uid, uid, dev, 'active'
    );
  }
  await run(
    'INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, members_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1000, 1000)',
    'room1', 'room1', '12345678', 'tok', 'uid1'
  );
  for (const [id, uid, creator] of [['m1', 'uid1', 1], ['m2', 'uid2', 0]] as const) {
    await run(
      'INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, proof_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1000, 1000)',
      id, 'room1', uid, 'approved', '12345678', creator, uid, 'p'
    );
  }
  const store = new D1ChatStore(d1);
  const claims = (uid: string) => ({
    verifyIdToken: async () => uid,
    verifyIdTokenClaims: async () => ({
      uid,
      authTimeSec: Math.floor(NOW / 1000),
      signInProvider: 'google.com',
      email: 'x@gmail.com',
    }),
  });
  return { store, claims };
}

describe('daily limit config parsing', () => {
  test('default 2000, invalid falls back, exempt deduped', () => {
    expect(parseDailyMessageLimitConfig(null)).toEqual({ limit: 2000, exemptUids: [] });
    expect(parseDailyMessageLimitConfig({ roomDailyBudget: 0 }).limit).toBe(2000);
    expect(parseDailyMessageLimitConfig({ roomDailyBudget: 2.5 }).limit).toBe(2000);
    expect(
      parseDailyMessageLimitConfig({
        roomDailyBudget: 50,
        dailyLimitExemptUids: ['a', 'a', '', 7, 'b'],
      })
    ).toEqual({ limit: 50, exemptUids: ['a', 'b'] });
  });
});

describe('developer message-limit endpoint', () => {
  test('GET default, PATCH saves + preserves kill-switch flags, non-dev 403, invalid 400', async () => {
    const { store, claims } = await seed();
    const deps = (uid: string) => ({ store, kv: makeFakeKv().kv, nowMs: NOW, ...claims(uid) }) as any;

    const got = await getDevMessageLimit({}, 'Bearer <redacted>', deps('uid3'));
    expect(got.status).toBe(200);
    expect(got.payload.limit).toBe(2000);
    expect(got.payload.exemptUids).toEqual([]);

    const saved = await updateDevMessageLimit(
      {}, { limit: 5, exemptUids: ['uid2'] }, 'Bearer <redacted>', deps('uid3')
    );
    expect(saved.status).toBe(200);
    expect(saved.payload.limit).toBe(5);
    expect(saved.payload.exemptUids).toEqual(['uid2']);
    expect((saved.payload.exempt as any[])[0].username).toBe('uid2');

    const config = await store.getPlatformConfig();
    expect(config?.data.writeApiEnabled).toBe(true);
    expect(config?.data.roomDailyBudget).toBe(5);

    expect((await getDevMessageLimit({}, 'Bearer <redacted>', deps('uid1'))).status).toBe(403);
    expect(
      (await updateDevMessageLimit({}, { limit: 0 }, 'Bearer <redacted>', deps('uid3'))).status
    ).toBe(400);
    expect(
      (await updateDevMessageLimit({}, { exemptUids: 'uid2' }, 'Bearer <redacted>', deps('uid3'))).status
    ).toBe(400);
  });
});

describe('send enforcement', () => {
  test('room budget caps total room messages across senders', async () => {
    const { store, claims } = await seed({ roomDailyBudget: 2 });
    const { kv } = makeFakeKv();
    for (let i = 0; i < 2; i++) {
      const res = await handleSendMessage(
        {}, { roomId: 'room1', text: `رسالة ${i}` }, 'Bearer <redacted>',
        { store, kv, nowMs: NOW + i * 3000, ...claims('uid1') } as any
      );
      expect(res.status).toBe(201);
    }
    const over = await handleSendMessage(
      {}, { roomId: 'room1', text: 'زائدة' }, 'Bearer <redacted>',
      { store, kv, nowMs: NOW + 6000, ...claims('uid1') } as any
    );
    expect(over.status).toBe(429);
    expect(String(over.payload.error)).toContain('(2 رسالة)');
  });

  test('exempt account has no daily cap', async () => {
    const { store, claims } = await seed({
      roomDailyBudget: 1,
      dailyLimitExemptUids: ['uid1'],
    });
    const { kv } = makeFakeKv();
    for (let i = 0; i < 3; i++) {
      const res = await handleSendMessage(
        {}, { roomId: 'room1', text: `رسالة ${i}` }, 'Bearer <redacted>',
        { store, kv, nowMs: NOW + i * 3000, ...claims('uid1') } as any
      );
      expect(res.status).toBe(201);
    }
    // Non-exempt member capped by room budget 1.
    const first = await handleSendMessage(
      {}, { roomId: 'room1', text: 'أولى' }, 'Bearer <redacted>',
      { store, kv, nowMs: NOW + 9000, ...claims('uid2') } as any
    );
    expect(first.status).toBe(201);
    const over = await handleSendMessage(
      {}, { roomId: 'room1', text: 'زائدة' }, 'Bearer <redacted>',
      { store, kv, nowMs: NOW + 12000, ...claims('uid2') } as any
    );
    expect(over.status).toBe(429);
  });

  test('creator distributes member limit + exempt; non-creator cannot', async () => {
    const { store, claims } = await seed({ roomDailyBudget: 100 });
    const deps = (uid: string) => ({ store, kv: makeFakeKv().kv, nowMs: NOW, ...claims(uid) }) as any;
    expect((await updateRoomSettings({}, 'room1', { memberMessageLimits: { uid2: 1 } }, 'Bearer x', deps('uid2'))).status).toBe(403);
    const saved = await updateRoomSettings({}, 'room1', { memberMessageLimits: { uid2: 1 }, memberLimitExemptUids: [] }, 'Bearer x', deps('uid1'));
    expect(saved.status).toBe(200);
    const { kv } = makeFakeKv();
    const send = (uid: string, i: number) => handleSendMessage({}, { roomId: 'room1', text: `m${i}` }, 'Bearer x', { store, kv, nowMs: NOW + i * 3000, ...claims(uid) } as any);
    expect((await send('uid2', 0)).status).toBe(201);
    const over = await send('uid2', 1);
    expect(over.status).toBe(429);
    expect(String(over.payload.error)).toContain('حدك اليومي في هذه الغرفة (1 رسالة)');
    // Creator exempts uid2 from member limit (room budget still applies).
    await updateRoomSettings({}, 'room1', { memberLimitExemptUids: ['uid2'] }, 'Bearer x', deps('uid1'));
    expect((await send('uid2', 2)).status).toBe(201);
    expect((await send('uid2', 3)).status).toBe(201);
  });
});

describe('per-room budget override', () => {
  test('resolver: valid override wins, invalid/null falls back to global', () => {
    expect(resolveRoomDailyBudget({ dailyBudget: 5 }, 2000)).toBe(5);
    expect(resolveRoomDailyBudget({ dailyBudget: null }, 2000)).toBe(2000);
    expect(resolveRoomDailyBudget({ dailyBudget: 0 }, 2000)).toBe(2000);
    expect(resolveRoomDailyBudget({}, 2000)).toBe(2000);
    expect(resolveRoomDailyBudget(null, 2000)).toBe(2000);
  });

  test('dev sets room budget, GET lists rooms with usage, clear restores global', async () => {
    const { store, claims } = await seed({ roomDailyBudget: 100 });
    const fake = makeFakeKv();
    const deps = (uid: string) => ({ store, kv: fake.kv, nowMs: NOW, ...claims(uid) }) as any;

    const before = await getDevMessageLimit({}, 'Bearer <redacted>', deps('uid3'));
    expect(before.status).toBe(200);
    const roomsBefore = before.payload.rooms as any[];
    expect(roomsBefore).toHaveLength(1);
    expect(roomsBefore[0].roomId).toBe('room1');
    expect(roomsBefore[0].dailyBudget).toBeNull();
    expect(roomsBefore[0].effectiveBudget).toBe(100);
    expect(roomsBefore[0].usedToday).toBe(0);

    // One real send -> usage shows in the rooms list.
    const sent = await handleSendMessage(
      {}, { roomId: 'room1', text: 'أولى' }, 'Bearer <redacted>',
      { store, kv: fake.kv, nowMs: NOW, ...claims('uid1') } as any
    );
    expect(sent.status).toBe(201);

    const saved = await updateDevMessageLimit(
      {}, { roomBudgets: [{ roomId: 'room1', budget: 1 }] }, 'Bearer <redacted>', deps('uid3')
    );
    expect(saved.status).toBe(200);
    expect((saved.payload.rooms as any[])[0].dailyBudget).toBe(1);
    expect((saved.payload.rooms as any[])[0].effectiveBudget).toBe(1);
    expect((saved.payload.rooms as any[])[0].usedToday).toBe(1);

    // Override 1 < global 100: room already used 1, next send capped.
    const over = await handleSendMessage(
      {}, { roomId: 'room1', text: 'زائدة' }, 'Bearer <redacted>',
      { store, kv: fake.kv, nowMs: NOW + 3000, ...claims('uid2') } as any
    );
    expect(over.status).toBe(429);
    expect(String(over.payload.error)).toContain('(1 رسالة)');

    // Invalid budget 400, unknown room 404, non-dev 403.
    expect((await updateDevMessageLimit(
      {}, { roomBudgets: [{ roomId: 'room1', budget: 0 }] }, 'Bearer <redacted>', deps('uid3')
    )).status).toBe(400);
    expect((await updateDevMessageLimit(
      {}, { roomBudgets: [{ roomId: 'nope', budget: 5 }] }, 'Bearer <redacted>', deps('uid3')
    )).status).toBe(404);
    expect((await updateDevMessageLimit(
      {}, { roomBudgets: [{ roomId: 'room1', budget: 5 }] }, 'Bearer <redacted>', deps('uid1')
    )).status).toBe(403);

    // Clear -> global applies again, sends flow.
    const cleared = await updateDevMessageLimit(
      {}, { roomBudgets: [{ roomId: 'room1', budget: null }] }, 'Bearer <redacted>', deps('uid3')
    );
    expect(cleared.status).toBe(200);
    expect((cleared.payload.rooms as any[])[0].dailyBudget).toBeNull();
    expect((cleared.payload.rooms as any[])[0].effectiveBudget).toBe(100);
    const after = await handleSendMessage(
      {}, { roomId: 'room1', text: 'بعد المسح' }, 'Bearer <redacted>',
      { store, kv: fake.kv, nowMs: NOW + 6000, ...claims('uid2') } as any
    );
    expect(after.status).toBe(201);
  });

  test('override above global raises the room cap', async () => {
    const { store, claims } = await seed({ roomDailyBudget: 1 });
    const fake = makeFakeKv();
    const deps = (uid: string) => ({ store, kv: fake.kv, nowMs: NOW, ...claims(uid) }) as any;
    await updateDevMessageLimit(
      {}, { roomBudgets: [{ roomId: 'room1', budget: 3 }] }, 'Bearer <redacted>', deps('uid3')
    );
    for (let i = 0; i < 3; i++) {
      const res = await handleSendMessage(
        {}, { roomId: 'room1', text: `m${i}` }, 'Bearer <redacted>',
        { store, kv: fake.kv, nowMs: NOW + i * 3000, ...claims('uid1') } as any
      );
      expect(res.status).toBe(201);
    }
    const over = await handleSendMessage(
      {}, { roomId: 'room1', text: 'زائدة' }, 'Bearer <redacted>',
      { store, kv: fake.kv, nowMs: NOW + 9000, ...claims('uid1') } as any
    );
    expect(over.status).toBe(429);
    expect(String(over.payload.error)).toContain('(3 رسالة)');
  });
});
