// SPEC-D1-1.0.0 D13/D17 (fix round D1-1.0.1, B3): resolveChatStore must
// fail LOUD (503) when the D1 binding is missing. The Firestore
// fallback is gone from the default path — it survives only behind the
// explicit, temporary env flag CHAT_ALLOW_FIRESTORE_FALLBACK=1, which
// the cutover checklist requires OFF (it exists so the contract tests
// can still drive the Firestore reference store).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { FirestoreChatStore } from '../functions/api/_lib/firestore-store';
import { resolveChatStore } from '../functions/api/_lib/notify-guard';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import {
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  TEST_ENV,
} from './helpers/chatapi-fake';

// F-QA2-1 (fix round D1-1.0.2): the local DB mirrors the migrated
// production schema — 0001 plus the 0002 messages_version column.
const SCHEMA = readFileSync(
  new URL('../migrations/0001_init.sql', import.meta.url),
  'utf-8'
) + readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8');
const NOW = 1780000000000;

describe('B3 — missing D1 binding fails loud (no silent Firestore fallback)', () => {
  test('no binding + flag off + service account present -> null (503, not Firestore)', async () => {
    const deps = guardDepsFor(newFakeDb(), makeFakeKv().kv, NOW);
    // The service account is present (as in production) — that used
    // to be enough for a silent Firestore fallback. It must not be.
    // (TEST_ENV itself carries the flag ON now, so build the flag-off
    // env explicitly from its service-account value.)
    const store = await resolveChatStore(
      { FCM_SERVICE_ACCOUNT_JSON: TEST_ENV.FCM_SERVICE_ACCOUNT_JSON },
      deps
    );
    expect(store).toBeNull();
  });

  test('no binding + no service account at all -> null', async () => {
    const deps = guardDepsFor(newFakeDb(), makeFakeKv().kv, NOW);
    const store = await resolveChatStore({}, deps);
    expect(store).toBeNull();
  });

  test('flag ON + service account -> the Firestore reference store (temporary gate, tests only)', async () => {
    const deps = guardDepsFor(newFakeDb(), makeFakeKv().kv, NOW);
    const store = await resolveChatStore(
      { ...TEST_ENV, CHAT_ALLOW_FIRESTORE_FALLBACK: '1' },
      deps
    );
    expect(store instanceof FirestoreChatStore).toBe(true);
  });

  test('flag ON but no service account -> null (the flag alone resolves nothing)', async () => {
    const deps = guardDepsFor(newFakeDb(), makeFakeKv().kv, NOW);
    // guardDepsFor injects an access token, so drop it: without any
    // credential the fallback cannot build REST deps.
    const { accessToken: _a, ...noTokenDeps } = deps as Record<string, unknown>;
    const store = await resolveChatStore(
      { CHAT_ALLOW_FIRESTORE_FALLBACK: '1' },
      noTokenDeps as never
    );
    expect(store).toBeNull();
  });

  test('CHAT_DB bound -> D1 store, flag irrelevant', async () => {
    const d1 = createSqliteD1(SCHEMA);
    const deps = guardDepsFor(newFakeDb(), makeFakeKv().kv, NOW);
    const store = await resolveChatStore({ CHAT_DB: d1 }, deps);
    expect(store instanceof D1ChatStore).toBe(true);
  });

  test('handler level: read with no binding and flag off answers 503', async () => {
    const db = newFakeDb();
    db.docs.set('platformConfig/chatapi', {
      readApiEnabled: true,
      writeApiEnabled: true,
      webhooksEnabled: true,
    });
    const deps = guardDepsFor(db, makeFakeKv().kv, NOW);
    const res = await fetchRoomMessagesPage(
      { FCM_SERVICE_ACCOUNT_JSON: TEST_ENV.FCM_SERVICE_ACCOUNT_JSON },
      { roomId: 'room1' },
      'Bearer id-uid1',
      deps
    );
    expect(res.status).toBe(503);
    expect(res.payload).toEqual({
      ok: false,
      error: 'الخدمة غير مهيأة حالياً.',
    });
  });
});
