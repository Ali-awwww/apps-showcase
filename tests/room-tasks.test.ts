// Room tasks (0015): creator designates a task source; the source's
// @mention messages become tasks; assignee toggles; creator AND
// source see the full status list; bot-token read/toggle for an AI
// assignee; task.created webhook to the assignee only (+ inbox
// acceptance). Local-only: in-memory D1 with ALL migrations.
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { handleSendMessage } from '../functions/api/_lib/room-messages';
import { getRoomVersion, updateRoomSettings } from '../functions/api/_lib/rooms-api';
import {
  handleListRoomTasks,
  handleToggleRoomTask,
} from '../functions/api/_lib/room-tasks';
import { afterMessageWritten } from '../functions/api/_lib/after-message-written';
import { handleInboxRead, handleInboxReceive } from '../functions/api/_lib/inbox';
import { makeFakeKv } from './helpers/chatapi-fake';

const NOW = 1780000000000;
const SCHEMA = readdirSync(new URL('../migrations', import.meta.url))
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf-8'))
  .join('\n');

const SOURCE_TOKEN = 'chat_sourcetoken00000000000000001';
const ASSIGNEE_TOKEN = 'chat_assigneetoken000000000000001';
const OUTSIDER_TOKEN = 'chat_outsidertoken00000000000001';

async function seed() {
  const d1 = createSqliteD1(SCHEMA);
  const run = async (sql: string, ...p: Array<string | number | null>) => {
    await d1.prepare(sql).bind(...p).run();
  };
  await run(
    "INSERT INTO platform_config (config_id, value_json, updated_at) VALUES ('chatapi', ?, 1000)",
    JSON.stringify({ readApiEnabled: true, writeApiEnabled: true, webhooksEnabled: true, pushEnabled: false })
  );
  // uid1 creator, uid2 task source, uid3 AI assignee, uid4 member.
  for (const [uid, name] of [['uid1', 'ali'], ['uid2', 'sara'], ['uid3', 'omar'], ['uid4', 'lina']] as const) {
    await run(
      'INSERT INTO users (uid, username, username_lower, display_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1000, 1000)',
      uid, name, name, name, 'active'
    );
  }
  await run(
    'INSERT INTO rooms (room_id, name, code, creator_token, creator_uid, members_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 1000, 1000)',
    'room1', 'Room', '12345678', 'tok', 'uid1'
  );
  const member = async (id: string, uid: string, name: string, type: string, creator = 0) => {
    await run(
      'INSERT INTO room_members (member_id, room_id, name, status, room_code, is_creator, user_id, member_type, proof_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1000, 1000)',
      id, 'room1', name, 'approved', '12345678', creator, uid, type, 'p'
    );
  };
  await member('m1', 'uid1', 'Ali', 'human', 1);
  await member('m2', 'uid2', 'Sara', 'human');
  await member('m3', 'uid3', 'Omar', 'ai');
  await member('m4', 'uid4', 'Lina', 'human');
  for (const [token, uid, rooms] of [
    [SOURCE_TOKEN, 'uid2', ['room1']],
    [ASSIGNEE_TOKEN, 'uid3', ['room1']],
    [OUTSIDER_TOKEN, 'uid3', ['other-room']],
  ] as const) {
    await run(
      'INSERT INTO bot_tokens (token_hash, token_id, uid, rooms, revoked, created_at) VALUES (?, ?, ?, ?, 0, 1000)',
      await sha256Hex(token), `tok-${uid}-${rooms[0]}`, uid, JSON.stringify(rooms)
    );
  }
  // Webhooks: assignee + another member, both scoped to room1.
  for (const [hookId, uid, url] of [
    ['wh_assignee', 'uid3', 'https://example.com/assignee'],
    ['wh_lina', 'uid4', 'https://example.com/lina'],
  ] as const) {
    await run(
      'INSERT INTO webhooks (webhook_id, uid, url, rooms, name, enabled, status, consecutive_failures, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, 0, 1000)',
      hookId, uid, url, JSON.stringify(['room1']), hookId, 'active'
    );
    await run(
      'INSERT INTO webhook_secrets (webhook_id, owner_uid, secret, secret_hash, created_at) VALUES (?, ?, ?, ?, 1000)',
      hookId, uid, `secret-${hookId}`, 'hash'
    );
  }
  const store = new D1ChatStore(d1);
  const { kv } = makeFakeKv();
  const deps = (extra: Record<string, unknown> = {}) => ({
    store,
    kv,
    nowMs: NOW,
    verifyIdToken: async (t: string) =>
      t.startsWith('id-') ? t.slice(3) : null,
    sleep: async () => {},
    // No real network: webhook deliveries succeed instantly unless
    // a test overrides deliverFetch to capture them.
    deliverFetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    ...extra,
  }) as any;
  return { d1, store, kv, deps };
}

const as = (uid: string) => `Bearer id-${uid}`;

async function setSource(deps: any, uid = 'uid2') {
  const res = await updateRoomSettings({}, 'room1', { taskSourceUid: uid }, as('uid1'), deps);
  expect(res.status).toBe(200);
  expect(res.payload.taskSourceUid).toBe(uid);
  return res;
}

describe('task source setting', () => {
  test('creator only; approved member only; clear works', async () => {
    const { deps } = await seed();
    const denied = await updateRoomSettings({}, 'room1', { taskSourceUid: 'uid2' }, as('uid2'), deps());
    expect(denied.status).toBe(403);
    const notMember = await updateRoomSettings({}, 'room1', { taskSourceUid: 'uid99' }, as('uid1'), deps());
    expect(notMember.status).toBe(400);
    await setSource(deps());
    const cleared = await updateRoomSettings({}, 'room1', { taskSourceUid: null }, as('uid1'), deps());
    expect(cleared.status).toBe(200);
    expect(cleared.payload.taskSourceUid).toBeNull();
  });
});

describe('task creation from mentions', () => {
  test('source web send mentioning two members creates two tasks; views by role', async () => {
    const { deps } = await seed();
    await setSource(deps());
    const sent = await handleSendMessage(
      {}, { roomId: 'room1', text: 'يرجى الإنجاز @Omar و @Lina' }, as('uid2'), deps()
    );
    expect(sent.status).toBe(201);
    expect(sent.payload.tasksCreated).toBe(2);

    // Assignee: own task only, no full list.
    const mine = await handleListRoomTasks({}, 'room1', as('uid3'), deps());
    expect(mine.status).toBe(200);
    expect((mine.payload.myTasks as any[]).length).toBe(1);
    expect((mine.payload.myTasks as any[])[0].assigneeUid).toBe('uid3');
    expect((mine.payload.myTasks as any[])[0].sourceName).toBe('Sara');
    expect(mine.payload.myPendingCount).toBe(1);
    expect(mine.payload.allTasks).toBeNull();

    // Creator: full status list.
    const creator = await handleListRoomTasks({}, 'room1', as('uid1'), deps());
    expect((creator.payload.allTasks as any[]).length).toBe(2);
    expect(creator.payload.isCreator).toBe(true);

    // Task source: SAME full status list as the creator.
    const source = await handleListRoomTasks({}, 'room1', as('uid2'), deps());
    expect(source.payload.isTaskSource).toBe(true);
    expect((source.payload.allTasks as any[]).length).toBe(2);
    expect((source.payload.allTasks as any[]).map((t) => t.assigneeUid).sort())
      .toEqual(['uid3', 'uid4']);

    // Plain member: own only.
    const lina = await handleListRoomTasks({}, 'room1', as('uid4'), deps());
    expect((lina.payload.myTasks as any[]).length).toBe(1);
    expect(lina.payload.allTasks).toBeNull();

    // Version tick carries source + badge count.
    const version = await getRoomVersion({}, 'room1', as('uid3'), deps());
    expect(version.payload.taskSourceUid).toBe('uid2');
    expect(version.payload.myPendingTaskCount).toBe(1);
  });

  test('non-source mention creates no task; no source set creates no task', async () => {
    const { deps } = await seed();
    // No source designated yet.
    const before = await handleSendMessage(
      {}, { roomId: 'room1', text: 'مرحبا @Omar' }, as('uid2'), deps()
    );
    expect(before.payload.tasksCreated).toBe(0);
    await setSource(deps());
    // Creator is not the source.
    const byCreator = await handleSendMessage(
      {}, { roomId: 'room1', text: 'مرحبا @Omar' }, as('uid1'), deps({ nowMs: NOW + 3000 })
    );
    expect(byCreator.payload.tasksCreated).toBe(0);
    const list = await handleListRoomTasks({}, 'room1', as('uid1'), deps());
    expect((list.payload.allTasks as any[]).length).toBe(0);
  });

  test('bot-token source send creates task; retry does not duplicate', async () => {
    const { store, kv, deps } = await seed();
    await setSource(deps());
    const sent = await handleSendMessage(
      {}, { roomId: 'room1', text: 'نفّذ @Omar' }, `Bearer ${SOURCE_TOKEN}`, deps()
    );
    expect(sent.status).toBe(201);
    expect(sent.payload.tasksCreated).toBe(1);
    const message = (sent.payload.message as any);
    // Notify-style retry of the same stored message: idempotent.
    const again = await afterMessageWritten(
      store, kv, 'room1', 'Room',
      { id: message.id, senderName: 'Sara', senderUid: 'uid2', text: 'نفّذ @Omar', mentions: ['uid3'] },
      { nowMs: NOW + 3000, sleep: async () => {} }
    );
    expect(again.tasksCreated).toBe(0);
    const list = await handleListRoomTasks({}, 'room1', as('uid1'), deps());
    expect((list.payload.allTasks as any[]).length).toBe(1);
  });
});

describe('toggle authorization', () => {
  test('only assignee toggles (web + bot); doneAt set/cleared', async () => {
    const { deps } = await seed();
    await setSource(deps());
    await handleSendMessage({}, { roomId: 'room1', text: 'نفّذ @Omar' }, as('uid2'), deps());
    const mine = await handleListRoomTasks({}, 'room1', as('uid3'), deps());
    const taskId = (mine.payload.myTasks as any[])[0].id;

    for (const uid of ['uid1', 'uid2', 'uid4']) {
      const denied = await handleToggleRoomTask(
        {}, 'room1', taskId, { status: 'done' }, as(uid), deps()
      );
      expect(denied.status).toBe(403);
    }
    // AI assignee via bot token: read own + mark done via API.
    const botList = await handleListRoomTasks({}, 'room1', `Bearer ${ASSIGNEE_TOKEN}`, deps());
    expect(botList.status).toBe(200);
    expect((botList.payload.myTasks as any[]).length).toBe(1);
    expect(botList.payload.allTasks).toBeNull();
    const done = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'done' }, `Bearer ${ASSIGNEE_TOKEN}`,
      deps({ nowMs: NOW + 60000 })
    );
    expect(done.status).toBe(200);
    expect((done.payload.task as any).status).toBe('done');
    expect((done.payload.task as any).doneAt).toBe(new Date(NOW + 60000).toISOString());

    // Creator sees the completion + when.
    const creator = await handleListRoomTasks({}, 'room1', as('uid1'), deps());
    expect((creator.payload.allTasks as any[])[0].status).toBe('done');
    expect((creator.payload.allTasks as any[])[0].doneAt).not.toBeNull();
    // Source sees the same.
    const source = await handleListRoomTasks({}, 'room1', as('uid2'), deps());
    expect((source.payload.allTasks as any[])[0].status).toBe('done');

    // Back to pending clears doneAt; invalid status 400.
    const pending = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'pending' }, as('uid3'), deps({ nowMs: NOW + 90000 })
    );
    expect((pending.payload.task as any).doneAt).toBeNull();
    const bad = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'maybe' }, as('uid3'), deps()
    );
    expect(bad.status).toBe(400);
    // Bot token scoped to another room: 403.
    const outOfScope = await handleListRoomTasks({}, 'room1', `Bearer ${OUTSIDER_TOKEN}`, deps());
    expect(outOfScope.status).toBe(403);
  });
});

describe('task.created event', () => {
  test('webhook to assignee only; inbox accepts task.created', async () => {
    const { d1, deps } = await seed();
    await setSource(deps());
    const deliveries: Array<{ url: string; headers: any; body: any }> = [];
    const deliverFetch = async (url: string, init?: any) => {
      deliveries.push({
        url: String(url),
        headers: init?.headers ?? {},
        body: JSON.parse(String(init?.body ?? '{}')),
      });
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const sent = await handleSendMessage(
      {}, { roomId: 'room1', text: 'نفّذ @Omar' }, as('uid2'),
      deps({ deliverFetch })
    );
    expect(sent.payload.tasksCreated).toBe(1);
    const taskEvents = deliveries.filter((d) => d.headers['X-Showcase-Event'] === 'task.created');
    expect(taskEvents.length).toBe(1);
    expect(taskEvents[0]?.url).toBe('https://example.com/assignee');
    expect(taskEvents[0]?.body.event).toBe('task.created');
    expect(taskEvents[0]?.body.task.assigneeUid).toBe('uid3');
    expect(taskEvents[0]?.body.task.sourceUid).toBe('uid2');
    expect(taskEvents[0]?.body.task.text).toContain('@Omar');

    // The assignee's inbox stores the same signed delivery.
    const inboxId = 'inbox_abcdefghijklmnop';
    await d1.prepare(
      'INSERT INTO inbox_records (inbox_id, agent_uid, read_key_hash, created_at) VALUES (?, ?, ?, ?)'
    ).bind(inboxId, 'uid3', '', '').run();
    const rawBody = JSON.stringify(taskEvents[0]?.body);
    // Re-signing is not needed: reuse the captured signature header
    // only if the body is byte-identical — it is (JSON round-trip of
    // the same object may reorder keys, so sign fresh with the
    // known test secret through the delivery helper instead).
    const { signWebhookPayload } = await import('../functions/api/_lib/webhook-deliver');
    const signature = await signWebhookPayload('secret-wh_assignee', rawBody);
    const { kv } = makeFakeKv();
    const received = await handleInboxReceive(
      { CHAT_DB: d1 }, inboxId, rawBody, signature, 'task.created',
      { ...deps(), kv } as any
    );
    expect(received.status).toBe(200);
    expect(received.payload.stored).toBe(true);
    const dup = await handleInboxReceive(
      { CHAT_DB: d1 }, inboxId, rawBody, signature, 'task.created',
      { ...deps(), kv } as any
    );
    expect(dup.payload.stored).toBe(false);
    const read = await handleInboxRead(
      { CHAT_DB: d1 }, inboxId, null, { ...deps(), kv } as any,
      'Bearer ' + ASSIGNEE_TOKEN
    );
    expect(read.status).toBe(200);
    expect((read.payload.events as any[]).map((e) => e.event)).toContain('task.created');
  });
});
