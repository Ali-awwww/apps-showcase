// Inbox record in D1 (migration 0010) — regression for 2026-12-12
// ~17:42 +03: KV free-tier READ quota exhausted (10048) because the
// legacy-event merge ran kv.list + one kv.get per legacy event on
// every one-minute reader poll while legacy_drained was still 0.
// The record and owner-index gets then threw, so every inbox read
// and receive returned 500. With the record in D1, read + receive
// must work even when every KV operation throws.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  handleInboxRead,
  handleInboxReceive,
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

const SCHEMA = [
  '0001_init',
  '0002_messages_version',
  '0003_creator_uid_index',
  '0004_push_subscriptions',
  '0005_typing_until',
  '0006_room_reports',
  '0007_inbox_events',
  '0008_inbox_legacy_drained',
  '0009_member_type_media_duration',
  '0010_inbox_records',
]
  .map((m) => readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8'))
  .join('\n');

async function makeWorld() {
  const db = newFakeDb();
  const fake = makeFakeKv();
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

async function seedRecord(
  world: Awaited<ReturnType<typeof makeWorld>>,
  readKeyHash: string
) {
  await world.d1
    .prepare(
      'INSERT INTO inbox_records (inbox_id, agent_uid, read_key_hash, created_at) VALUES (?, ?, ?, ?)'
    )
    .bind(INBOX_ID, AGENT_UID, readKeyHash, new Date(BASE_MS).toISOString())
    .run();
}

function breakKv(world: Awaited<ReturnType<typeof makeWorld>>) {
  const quota = async () => {
    throw new Error('KV get() limit exceeded for the day.');
  };
  world.kv.get = quota;
  world.kv.put = quota;
  world.kv.list = quota;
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

describe('inbox record in D1 (KV read quota exhausted)', () => {
  test('receive + readKey read work with every KV operation throwing', async () => {
    const world = await makeWorld();
    await seedRecord(world, await sha256Hex(READ_KEY));
    breakKv(world);

    const stored = await deliver(world, 'msg1');
    expect(stored.status).toBe(200);
    expect(stored.payload.stored).toBe(true);

    const read = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(read.status).toBe(200);
    expect(read.payload.count).toBe(1);
  });

  test('seeded row with empty hash: receive works, readKey read is 500 until backfill', async () => {
    const world = await makeWorld();
    await seedRecord(world, '');
    breakKv(world);

    const stored = await deliver(world, 'msg1');
    expect(stored.status).toBe(200);

    const read = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(read.status).toBe(500);
  });

  test('KV record backfills into D1 on first read', async () => {
    const world = await makeWorld();
    await world.kv.put(
      `inbox:${INBOX_ID}`,
      JSON.stringify({
        agentUid: AGENT_UID,
        readKeyHash: await sha256Hex(READ_KEY),
        createdAt: new Date(BASE_MS).toISOString(),
      })
    );

    const read = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(read.status).toBe(200);

    const row = await world.d1
      .prepare('SELECT agent_uid FROM inbox_records WHERE inbox_id = ?')
      .bind(INBOX_ID)
      .first<{ agent_uid: string }>();
    expect(row?.agent_uid).toBe(AGENT_UID);
  });

  test('unknown inbox with KV down is 500, not a silent 404', async () => {
    const world = await makeWorld();
    breakKv(world);
    const read = await handleInboxRead(world.env, INBOX_ID, READ_KEY, world.deps);
    expect(read.status).toBe(500);
  });
});
