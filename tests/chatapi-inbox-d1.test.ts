// Inbox events + cursor in D1 (migration 0007) — regression for
// 2026-12-12: KV free-tier write quota (1,000/day) exhausted, the
// cursor put threw, and every inbox read returned 500 with events
// stuck undelivered; webhook event puts failed too. With CHAT_DB
// bound, receive + read must work even when every KV put throws.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  handleInboxRead,
  handleInboxReceive,
  inboxEventKey,
} from '../functions/api/_lib/inbox';
import {
  buildWebhookPayload,
  signWebhookPayload,
} from '../functions/api/_lib/webhook-deliver';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  TEST_ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
} from './helpers/chatapi-fake';

const AGENT_UID = 'uid1';
const ROOM_ID = 'room1';
const INBOX_ID = 'inbox_AAAAAAAAAAAAAAAA';
const READ_KEY = 'ibk_test-read-key-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SECRET1 = 'whsec_agent1-secret';
const BASE_MS = 1780000000000;

// Full production schema: env.CHAT_DB also makes resolveChatStore
// pick the D1 store, so webhooks/config must exist in D1 too.
const SCHEMA = [
  '0001_init',
  '0002_messages_version',
  '0003_creator_uid_index',
  '0004_push_subscriptions',
  '0005_typing_until',
  '0006_room_reports',
  '0007_inbox_events',
]
  .map((m) => readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8'))
  .join('\n');

async function makeWorld(kvPutThrows = true) {
  const db = newFakeDb();
  db.docs.set('platformConfig/chatapi', { webhooksEnabled: true });
  db.docs.set(`users/${AGENT_UID}/webhooks/wh_agent1`, {
    url: `https://apps-showcase.pages.dev/api/inbox/${INBOX_ID}`,
    rooms: [ROOM_ID],
    enabled: true,
    status: 'active',
  });
  db.docs.set('webhookSecrets/wh_agent1', {
    ownerUid: AGENT_UID,
    secret: SECRET1,
    secretHash: 'hash1',
  });
  const fake = makeFakeKv();
  const readKeyHash = await sha256Hex(READ_KEY);
  await fake.kv.put(
    `inbox:${INBOX_ID}`,
    JSON.stringify({
      agentUid: AGENT_UID,
      readKeyHash,
      createdAt: new Date(BASE_MS).toISOString(),
    })
  );
  if (kvPutThrows) {
    // KV write quota exhausted: every put fails like production.
    fake.kv.put = async () => {
      throw new Error('KV put() limit exceeded for the day.');
    };
  }
  const d1 = createSqliteD1(SCHEMA);
  await d1
    .prepare(
      'INSERT INTO platform_config (config_id, value_json, updated_at) VALUES (?, ?, ?)'
    )
    .bind('chatapi', JSON.stringify({ webhooksEnabled: true }), BASE_MS)
    .run();
  await d1
    .prepare(
      'INSERT INTO webhooks (webhook_id, uid, url, rooms, name, enabled, status, consecutive_failures, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, 0, ?)'
    )
    .bind(
      'wh_agent1',
      AGENT_UID,
      `https://apps-showcase.pages.dev/api/inbox/${INBOX_ID}`,
      JSON.stringify([ROOM_ID]),
      'inbox',
      'active',
      BASE_MS
    )
    .run();
  await d1
    .prepare(
      'INSERT INTO webhook_secrets (webhook_id, owner_uid, secret, secret_hash, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    .bind('wh_agent1', AGENT_UID, SECRET1, 'hash1', BASE_MS)
    .run();
  const env = { ...TEST_ENV, CHAT_DB: d1 };
  const deps = guardDepsFor(db, fake.kv);
  return { db, ...fake, deps, env, d1 };
}

async function deliver(
  world: Awaited<ReturnType<typeof makeWorld>>,
  messageId: string,
  nowMs = BASE_MS
) {
  const body = JSON.stringify(
    buildWebhookPayload(
      ROOM_ID,
      'غرفة الاختبار',
      { id: messageId, senderName: 'معاذ', text: 'مرحبا' },
      nowMs
    )
  );
  const signature = await signWebhookPayload(SECRET1, body);
  return handleInboxReceive(world.env, INBOX_ID, body, signature, 'message.created', {
    ...world.deps,
    nowMs,
  });
}

describe('inbox D1 storage (KV write quota exhausted)', () => {
  test('receive stores in D1 and read delivers + advances cursor despite KV put failures', async () => {
    const world = await makeWorld();
    const stored = await deliver(world, 'msg1');
    expect(stored.status).toBe(200);
    expect(stored.payload.stored).toBe(true);

    const first = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(first.status).toBe(200);
    expect(first.payload.count).toBe(1);

    // Cursor advanced in D1: second read is empty, still 200.
    const second = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(second.status).toBe(200);
    expect(second.payload.count).toBe(0);
  });

  test('duplicate delivery answers stored:false and delivers once', async () => {
    const world = await makeWorld();
    await deliver(world, 'msg1');
    const dup = await deliver(world, 'msg1', BASE_MS + 1000);
    expect(dup.status).toBe(200);
    expect(dup.payload.stored).toBe(false);
    expect(dup.payload.duplicate).toBe(true);

    const read = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(read.payload.count).toBe(1);
  });

  test('legacy KV event is merged and delivered once', async () => {
    const world = await makeWorld(false);
    const legacy = {
      ...buildWebhookPayload(
        ROOM_ID,
        'غرفة الاختبار',
        { id: 'legacy1', senderName: 'فريم', text: 'قديمة' },
        BASE_MS
      ),
      receivedAt: new Date(BASE_MS).toISOString(),
    };
    await world.kv.put(inboxEventKey(INBOX_ID, 'legacy1'), JSON.stringify(legacy));
    await deliver(world, 'msg2', BASE_MS + 2000);

    const first = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(first.status).toBe(200);
    expect(first.payload.count).toBe(2);

    const second = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(second.payload.count).toBe(0);
  });

  test('events older than 7 days are pruned on receive', async () => {
    const world = await makeWorld();
    await deliver(world, 'old1', BASE_MS);
    await deliver(world, 'new1', BASE_MS + 8 * 24 * 3600 * 1000);
    const read = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(read.payload.count).toBe(1);
    const events = read.payload.events as Array<any>;
    expect(events[0].message.id).toBe('new1');
  });
});
