// SPEC-NOTIF-1.1.0 §8/§11 (B3) — push data-access methods on the D1
// store, over the real migration SQL (0001–0004) via the sqlite shim.
// TDD: written BEFORE the methods exist on ChatStore/D1ChatStore.
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';

const SCHEMA = ['0001_init', '0002_messages_version', '0003_creator_uid_index', '0004_push_subscriptions', '0006_room_reports']
  .map((m) => readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8'))
  .join('\n');

const SUB_A = {
  endpoint: 'https://push.example.net/push/aaa',
  uid: 'uid1',
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};
const SUB_B = { ...SUB_A, endpoint: 'https://push.example.net/push/bbb' };
const SUB_C = { ...SUB_A, uid: 'uid2', endpoint: 'https://push.example.net/push/ccc' };

function freshStore() {
  const d1 = createSqliteD1(SCHEMA);
  return { d1, store: new D1ChatStore(d1) };
}

describe('push subscriptions (D1)', () => {
  test('upsert inserts, then re-upsert updates last_seen_at without duplicating', async () => {
    const { d1, store } = freshStore();
    try {
      await store.upsertPushSubscription(SUB_A, 1000);
      await store.upsertPushSubscription(SUB_A, 2000);
      const subs = await store.listPushSubscriptions('uid1');
      expect(subs.length).toBe(1);
      expect(subs[0].endpoint).toBe(SUB_A.endpoint);
      expect(subs[0].uid).toBe('uid1');
      expect(subs[0].p256dh).toBe(SUB_A.p256dh);
      expect(subs[0].auth).toBe(SUB_A.auth);
      expect(subs[0].createdAtMs).toBe(1000);
      expect(subs[0].lastSeenAtMs).toBe(2000);
      expect(subs[0].fcmToken).toBeNull();
    } finally {
      d1.close();
    }
  });

  test('deleting one endpoint leaves the other devices of the same user', async () => {
    const { d1, store } = freshStore();
    try {
      await store.upsertPushSubscription(SUB_A, 1000);
      await store.upsertPushSubscription(SUB_B, 1000);
      await store.deletePushSubscription(SUB_A.endpoint);
      const subs = await store.listPushSubscriptions('uid1');
      expect(subs.map((s) => s.endpoint)).toEqual([SUB_B.endpoint]);
    } finally {
      d1.close();
    }
  });

  test('listPushSubscriptionsForUsers returns only the asked users, grouped by uid', async () => {
    const { d1, store } = freshStore();
    try {
      await store.upsertPushSubscription(SUB_A, 1000);
      await store.upsertPushSubscription(SUB_B, 1000);
      await store.upsertPushSubscription(SUB_C, 1000);
      const map = await store.listPushSubscriptionsForUsers(['uid1', 'uid2']);
      expect(map['uid1'].map((s) => s.endpoint).sort()).toEqual(
        [SUB_A.endpoint, SUB_B.endpoint].sort()
      );
      expect(map['uid2'].map((s) => s.endpoint)).toEqual([SUB_C.endpoint]);
      expect(await store.listPushSubscriptionsForUsers([])).toEqual({});
      expect(await store.listPushSubscriptionsForUsers(['nobody'])).toEqual({});
    } finally {
      d1.close();
    }
  });

  test('deletePushSubscriptionsForUser removes every device of that user only', async () => {
    const { d1, store } = freshStore();
    try {
      await store.upsertPushSubscription(SUB_A, 1000);
      await store.upsertPushSubscription(SUB_B, 1000);
      await store.upsertPushSubscription(SUB_C, 1000);
      await store.deletePushSubscriptionsForUser('uid1');
      expect(await store.listPushSubscriptions('uid1')).toEqual([]);
      expect((await store.listPushSubscriptions('uid2')).length).toBe(1);
    } finally {
      d1.close();
    }
  });

  test('deleteUserCascade also removes the user push subscriptions', async () => {
    const { d1, store } = freshStore();
    try {
      await store.upsertPushSubscription(SUB_A, 1000);
      await store.deleteUserCascade('uid1');
      expect(await store.listPushSubscriptions('uid1')).toEqual([]);
    } finally {
      d1.close();
    }
  });
});

describe('push settings + mutes (D1)', () => {
  test('no settings row means enabled (null); put/get round-trips the switch', async () => {
    const { d1, store } = freshStore();
    try {
      expect(await store.getPushSetting('uid1')).toBeNull();
      await store.putPushSetting('uid1', false, 1000);
      expect(await store.getPushSetting('uid1')).toBe(false);
      await store.putPushSetting('uid1', true, 2000);
      expect(await store.getPushSetting('uid1')).toBe(true);
    } finally {
      d1.close();
    }
  });

  test('muting one room leaves another room unmuted; unmute clears the row', async () => {
    const { d1, store } = freshStore();
    try {
      expect(await store.getPushMute('uid1', 'room1')).toBeNull();
      await store.putPushMute('uid1', 'room1', true, 1000);
      expect(await store.getPushMute('uid1', 'room1')).toBe(true);
      expect(await store.getPushMute('uid1', 'room2')).toBeNull();
      await store.putPushMute('uid1', 'room2', true, 1000);
      await store.deletePushMute('uid1', 'room1');
      expect(await store.getPushMute('uid1', 'room1')).toBeNull();
      expect(await store.getPushMute('uid1', 'room2')).toBe(true);
      await store.putPushMute('uid1', 'room2', false, 2000);
      expect(await store.getPushMute('uid1', 'room2')).toBe(false);
    } finally {
      d1.close();
    }
  });
});
