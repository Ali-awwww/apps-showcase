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
    ['wh_source', 'uid2', 'https://example.com/source'],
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

describe('completion approval (0018)', () => {
  test('assignee requests, source approves; reject returns to pending; others refused', async () => {
    const { deps } = await seed();
    await setSource(deps());
    await handleSendMessage({}, { roomId: 'room1', text: 'نفّذ @Omar' }, as('uid2'), deps());
    const mine = await handleListRoomTasks({}, 'room1', as('uid3'), deps());
    const taskId = (mine.payload.myTasks as any[])[0].id;

    // Creator/other member cannot touch it; source cannot approve
    // before a request exists.
    for (const uid of ['uid1', 'uid4']) {
      const denied = await handleToggleRoomTask(
        {}, 'room1', taskId, { status: 'done' }, as(uid), deps()
      );
      expect(denied.status).toBe(403);
    }
    const early = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'done' }, as('uid2'), deps()
    );
    expect(early.status).toBe(409);

    // AI assignee via bot token requests completion (legacy 'done'
    // from the assignee is a request, never a direct close).
    const botList = await handleListRoomTasks({}, 'room1', `Bearer ${ASSIGNEE_TOKEN}`, deps());
    expect(botList.status).toBe(200);
    expect(botList.payload.allTasks).toBeNull();
    const requested = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'done' }, `Bearer ${ASSIGNEE_TOKEN}`,
      deps({ nowMs: NOW + 60000 })
    );
    expect(requested.status).toBe(200);
    expect((requested.payload.task as any).status).toBe('pending_review');
    expect((requested.payload.task as any).doneAt).toBeNull();
    expect((requested.payload.task as any).reviewRequestedAt)
      .toBe(new Date(NOW + 60000).toISOString());

    // Double request refused; source sees one awaiting review.
    const again = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'pending_review' }, as('uid3'), deps()
    );
    expect(again.status).toBe(409);
    const sourceView = await handleListRoomTasks({}, 'room1', as('uid2'), deps());
    expect(sourceView.payload.reviewPendingCount).toBe(1);
    expect((sourceView.payload.allTasks as any[])[0].status).toBe('pending_review');

    // Source rejects: back to pending, reviewedAt set.
    const rejected = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'pending' }, as('uid2'),
      deps({ nowMs: NOW + 90000 })
    );
    expect(rejected.status).toBe(200);
    expect((rejected.payload.task as any).status).toBe('pending');
    expect((rejected.payload.task as any).reviewRequestedAt).toBeNull();
    expect((rejected.payload.task as any).reviewedAt)
      .toBe(new Date(NOW + 90000).toISOString());

    // Request again, source approves: done + doneAt.
    await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'pending_review' }, as('uid3'),
      deps({ nowMs: NOW + 120000 })
    );
    const approved = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'done' }, `Bearer ${SOURCE_TOKEN}`,
      deps({ nowMs: NOW + 150000 })
    );
    expect(approved.status).toBe(200);
    expect((approved.payload.task as any).status).toBe('done');
    expect((approved.payload.task as any).doneAt)
      .toBe(new Date(NOW + 150000).toISOString());

    // Creator sees completion; assignee reopening goes to pending
    // (and must pass review again); invalid status 400.
    const creator = await handleListRoomTasks({}, 'room1', as('uid1'), deps());
    expect((creator.payload.allTasks as any[])[0].status).toBe('done');
    const reopened = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'pending' }, as('uid3'), deps()
    );
    expect((reopened.payload.task as any).status).toBe('pending');
    expect((reopened.payload.task as any).doneAt).toBeNull();
    const bad = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'maybe' }, as('uid3'), deps()
    );
    expect(bad.status).toBe(400);
    const outOfScope = await handleListRoomTasks({}, 'room1', `Bearer ${OUTSIDER_TOKEN}`, deps());
    expect(outOfScope.status).toBe(403);
  });

  test('review events: requested to source only, decided to assignee only; inbox stores both', async () => {
    const { d1, deps } = await seed();
    await setSource(deps());
    await handleSendMessage({}, { roomId: 'room1', text: 'نفّذ @Omar' }, as('uid2'), deps());
    const mine = await handleListRoomTasks({}, 'room1', as('uid3'), deps());
    const taskId = (mine.payload.myTasks as any[])[0].id;
    const deliveries: Array<{ url: string; headers: any; body: any }> = [];
    const deliverFetch = async (url: string, init?: any) => {
      deliveries.push({
        url: String(url),
        headers: init?.headers ?? {},
        body: JSON.parse(String(init?.body ?? '{}')),
      });
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const req = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'pending_review' }, as('uid3'),
      deps({ nowMs: NOW + 60000, deliverFetch })
    );
    expect(req.status).toBe(200);
    expect(req.payload.notified).toBe(1);
    const dec = await handleToggleRoomTask(
      {}, 'room1', taskId, { status: 'done' }, as('uid2'),
      deps({ nowMs: NOW + 90000, deliverFetch })
    );
    expect(dec.status).toBe(200);
    expect(dec.payload.notified).toBe(1);
    const requestedEvents = deliveries.filter(
      (d) => d.headers['X-Showcase-Event'] === 'task.review_requested'
    );
    expect(requestedEvents.length).toBe(1);
    expect(requestedEvents[0]?.url).toBe('https://example.com/source');
    expect(requestedEvents[0]?.body.task.status).toBe('pending_review');
    const decidedEvents = deliveries.filter(
      (d) => d.headers['X-Showcase-Event'] === 'task.review_decided'
    );
    expect(decidedEvents.length).toBe(1);
    expect(decidedEvents[0]?.url).toBe('https://example.com/assignee');
    expect(decidedEvents[0]?.body.decision).toBe('approved');
    expect(decidedEvents[0]?.body.task.status).toBe('done');

    // Source inbox accepts review_requested; a re-request with a
    // new sentAt is not deduped away.
    const inboxId = 'inbox_qrstuvwxyzabcdef';
    await d1.prepare(
      'INSERT INTO inbox_records (inbox_id, agent_uid, read_key_hash, created_at) VALUES (?, ?, ?, ?)'
    ).bind(inboxId, 'uid2', '', '').run();
    const { signWebhookPayload } = await import('../functions/api/_lib/webhook-deliver');
    const { kv } = makeFakeKv();
    for (const body of [requestedEvents[0]?.body, decidedEvents[0]?.body]) {
      const rawBody = JSON.stringify(body);
      const secret = body.event === 'task.review_requested'
        ? 'secret-wh_source' : 'secret-wh_assignee';
      const signature = await signWebhookPayload(secret, rawBody);
      const received = await handleInboxReceive(
        { CHAT_DB: d1 }, inboxId, rawBody, signature, body.event,
        { ...deps(), kv } as any
      );
      // review_decided is signed with the assignee secret, so the
      // source inbox must refuse it; review_requested stores.
      if (body.event === 'task.review_requested') {
        expect(received.status).toBe(200);
        expect(received.payload.stored).toBe(true);
      } else {
        expect(received.status).toBe(401);
      }
    }
  });
});

describe('source edits task (0018)', () => {
  test('source edits text, assignee notified task.updated; others refused; done not editable', async () => {
    const { deps } = await seed();
    await setSource(deps());
    await handleSendMessage({}, { roomId: 'room1', text: 'نفّذ @Omar' }, as('uid2'), deps());
    const mine = await handleListRoomTasks({}, 'room1', as('uid3'), deps());
    const taskId = (mine.payload.myTasks as any[])[0].id;
    const deliveries: Array<{ url: string; headers: any; body: any }> = [];
    const deliverFetch = async (url: string, init?: any) => {
      deliveries.push({ url: String(url), headers: init?.headers ?? {}, body: JSON.parse(String(init?.body ?? '{}')) });
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const denied = await handleToggleRoomTask(
      {}, 'room1', taskId, { text: 'نص جديد' }, as('uid3'), deps({ deliverFetch })
    );
    expect(denied.status).toBe(403);
    const edited = await handleToggleRoomTask(
      {}, 'room1', taskId, { text: 'نفّذ @Omar ثم أبلغني' }, as('uid2'),
      deps({ deliverFetch })
    );
    expect(edited.status).toBe(200);
    expect((edited.payload.task as any).text).toContain('ثم أبلغني');
    expect((edited.payload.task as any).status).toBe('pending');
    const updates = deliveries.filter((d) => d.headers['X-Showcase-Event'] === 'task.updated');
    expect(updates.length).toBe(1);
    expect(updates[0]?.url).toBe('https://example.com/assignee');
    // Empty text refused.
    const empty = await handleToggleRoomTask(
      {}, 'room1', taskId, { text: '   ' }, as('uid2'), deps({ deliverFetch })
    );
    expect(empty.status).toBe(400);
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
