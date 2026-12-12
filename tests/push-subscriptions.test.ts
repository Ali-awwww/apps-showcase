// SPEC-NOTIF-1.1.0 §6/§11 (B5) — push-subscriptions / push-mutes /
// push-settings routes: identity, ownership, field validation.
// TDD: written BEFORE functions/api/push-*.ts.
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  handlePushSubscriptionDelete,
  handlePushSubscriptionPost,
} from '../functions/api/push-subscriptions';
import {
  handlePushMuteDelete,
  handlePushMuteGet,
  handlePushMutePost,
} from '../functions/api/push-mutes';
import {
  handlePushSettingsGet,
  handlePushSettingsPost,
} from '../functions/api/push-settings';
import { guardDepsFor, makeFakeKv, newFakeDb } from './helpers/chatapi-fake';

const SCHEMA = ['0001_init', '0002_messages_version', '0003_creator_uid_index', '0004_push_subscriptions']
  .map((m) => readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8'))
  .join('\n');

const P256DH =
  'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/aaa';

async function seededStore() {
  const d1 = createSqliteD1(SCHEMA);
  const store = new D1ChatStore(d1);
  await store.putRoom('room1', {
    name: 'غرفة الاختبار',
    code: 'ROOM1CODE',
    creatorToken: 'tok1',
    createdAt: new Date(1000),
  });
  await store.putRoomMember('room1', 'mem1', { userId: 'uid1', status: 'approved', createdAt: new Date(1000) });
  await store.putRoomMember('room1', 'mem2', { userId: 'uid2', status: 'approved', createdAt: new Date(1000) });
  return { d1, store };
}

function depsFor(store: D1ChatStore) {
  const { kv } = makeFakeKv();
  return guardDepsFor(newFakeDb(), kv, 1780000000000) as any;
}

const VALID_BODY = { endpoint: ENDPOINT, p256dh: P256DH, auth: AUTH };

describe('POST /api/push-subscriptions', () => {
  test('401 without a bearer ID token; bot tokens cannot subscribe', async () => {
    const { d1, store } = await seededStore();
    try {
      const deps = { ...depsFor(store), store };
      expect((await handlePushSubscriptionPost({}, VALID_BODY, null, deps)).status).toBe(401);
      expect(
        (await handlePushSubscriptionPost({}, VALID_BODY, 'Bearer chat_abc', deps)).status
      ).toBe(401);
    } finally {
      d1.close();
    }
  });

  test('400 on missing/invalid fields; 200 saves a valid subscription', async () => {
    const { d1, store } = await seededStore();
    try {
      const deps = { ...depsFor(store), store };
      const auth = 'Bearer id-uid1';
      expect((await handlePushSubscriptionPost({}, {}, auth, deps)).status).toBe(400);
      expect(
        (await handlePushSubscriptionPost({}, { ...VALID_BODY, endpoint: 'http://x.test/p' }, auth, deps)).status
      ).toBe(400);
      expect(
        (await handlePushSubscriptionPost({}, { ...VALID_BODY, endpoint: 'not-a-url' }, auth, deps)).status
      ).toBe(400);
      // p256dh must be a 65-byte uncompressed point (0x04 first byte).
      expect(
        (await handlePushSubscriptionPost({}, { ...VALID_BODY, p256dh: AUTH }, auth, deps)).status
      ).toBe(400);
      expect(
        (await handlePushSubscriptionPost({}, { ...VALID_BODY, p256dh: '!!!not-base64url' }, auth, deps)).status
      ).toBe(400);
      // auth must be exactly 16 bytes.
      expect(
        (await handlePushSubscriptionPost({}, { ...VALID_BODY, auth: P256DH }, auth, deps)).status
      ).toBe(400);
      const ok = await handlePushSubscriptionPost({}, VALID_BODY, auth, deps);
      expect(ok.status).toBe(200);
      expect(ok.payload).toEqual({ ok: true });
      const subs = await store.listPushSubscriptions('uid1');
      expect(subs.length).toBe(1);
      expect(subs[0].endpoint).toBe(ENDPOINT);
      // Re-saving the same endpoint refreshes last_seen_at, no duplicate.
      const again = await handlePushSubscriptionPost({}, VALID_BODY, auth, {
        ...deps,
        nowMs: 1780000001000,
      });
      expect(again.status).toBe(200);
      expect((await store.listPushSubscriptions('uid1')).length).toBe(1);
    } finally {
      d1.close();
    }
  });
});

describe('DELETE /api/push-subscriptions', () => {
  test('404 for an endpoint owned by another user; 200 deletes your own', async () => {
    const { d1, store } = await seededStore();
    try {
      const deps = { ...depsFor(store), store };
      await store.upsertPushSubscription(
        { endpoint: ENDPOINT, uid: 'uid1', p256dh: P256DH, auth: AUTH },
        1000
      );
      // uid2 cannot delete uid1's subscription (and learns nothing:
      // the answer is the same 404 as for a missing endpoint).
      const foreign = await handlePushSubscriptionDelete(
        {},
        { endpoint: ENDPOINT },
        'Bearer id-uid2',
        deps
      );
      expect(foreign.status).toBe(404);
      expect((await store.listPushSubscriptions('uid1')).length).toBe(1);
      const missing = await handlePushSubscriptionDelete(
        {},
        { endpoint: 'https://fcm.googleapis.com/fcm/send/nope' },
        'Bearer id-uid1',
        deps
      );
      expect(missing.status).toBe(404);
      const ok = await handlePushSubscriptionDelete({}, { endpoint: ENDPOINT }, 'Bearer id-uid1', deps);
      expect(ok.status).toBe(200);
      expect(await store.listPushSubscriptions('uid1')).toEqual([]);
    } finally {
      d1.close();
    }
  });
});

describe('POST/DELETE /api/push-mutes', () => {
  test('401 without auth; 403 for a non-member; mute/unmute round-trips per room', async () => {
    const { d1, store } = await seededStore();
    try {
      const deps = { ...depsFor(store), store };
      expect((await handlePushMutePost({}, { roomId: 'room1' }, null, deps)).status).toBe(401);
      // uid9 is no member of room1.
      expect(
        (await handlePushMutePost({}, { roomId: 'room1' }, 'Bearer id-uid9', deps)).status
      ).toBe(403);
      const muted = await handlePushMutePost({}, { roomId: 'room1' }, 'Bearer id-uid1', deps);
      expect(muted.status).toBe(200);
      expect(muted.payload).toEqual({ ok: true, muted: true });
      expect(await store.getPushMute('uid1', 'room1')).toBe(true);
      const unmuted = await handlePushMutePost(
        {},
        { roomId: 'room1', muted: false },
        'Bearer id-uid1',
        deps
      );
      expect(unmuted.payload).toEqual({ ok: true, muted: false });
      expect(await store.getPushMute('uid1', 'room1')).toBe(false);
      const deleted = await handlePushMuteDelete({}, { roomId: 'room1' }, 'Bearer id-uid1', deps);
      expect(deleted.status).toBe(200);
      expect(await store.getPushMute('uid1', 'room1')).toBeNull();
      // GET reads the bell state: muted, then unmuted after a re-mute + delete.
      const readUnmuted = await handlePushMuteGet({}, 'room1', 'Bearer id-uid1', deps);
      expect(readUnmuted.payload).toEqual({ ok: true, muted: false });
      await handlePushMutePost({}, { roomId: 'room1' }, 'Bearer id-uid1', deps);
      const readMuted = await handlePushMuteGet({}, 'room1', 'Bearer id-uid1', deps);
      expect(readMuted.payload).toEqual({ ok: true, muted: true });
      expect((await handlePushMuteGet({}, 'room1', 'Bearer id-uid9', deps)).status).toBe(403);
      // A bad room id is a 400, never a membership probe.
      expect(
        (await handlePushMutePost({}, { roomId: 'bad id!' }, 'Bearer id-uid1', deps)).status
      ).toBe(400);
    } finally {
      d1.close();
    }
  });
});

describe('POST/GET /api/push-settings', () => {
  test('GET defaults to enabled + unsubscribed; POST validates and stores the switch', async () => {
    const { d1, store } = await seededStore();
    try {
      const deps = { ...depsFor(store), store };
      const auth = 'Bearer id-uid1';
      const initial = await handlePushSettingsGet({}, auth, deps);
      expect(initial.status).toBe(200);
      expect(initial.payload).toEqual({ ok: true, enabled: true, subscribed: false });
      expect((await handlePushSettingsGet({}, null, deps)).status).toBe(401);
      expect(
        (await handlePushSettingsPost({}, { enabled: 'yes' }, auth, deps)).status
      ).toBe(400);
      const off = await handlePushSettingsPost({}, { enabled: false }, auth, deps);
      expect(off.status).toBe(200);
      expect(off.payload).toEqual({ ok: true, enabled: false });
      expect(await store.getPushSetting('uid1')).toBe(false);
      await store.upsertPushSubscription(
        { endpoint: ENDPOINT, uid: 'uid1', p256dh: P256DH, auth: AUTH },
        1000
      );
      const after = await handlePushSettingsGet({}, auth, deps);
      expect(after.payload).toEqual({ ok: true, enabled: false, subscribed: true });
    } finally {
      d1.close();
    }
  });
});
