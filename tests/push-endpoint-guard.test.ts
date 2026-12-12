// SPEC-PUSHFIX-1.0.0 — push subscription abuse guard (Conan audit
// 2026-12-12): known push-service hosts only, per-user cap with
// oldest-trim, registration rate limit, fan-out guard for legacy rows.
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  isAllowedPushEndpoint,
  MAX_PUSH_SUBSCRIPTIONS_PER_USER,
} from '../functions/api/_lib/push-endpoint';
import { fanOutPushNotifications } from '../functions/api/_lib/push-fanout';
import { handlePushSubscriptionPost } from '../functions/api/push-subscriptions';
import { guardDepsFor, makeFakeKv, newFakeDb } from './helpers/chatapi-fake';

const SCHEMA = ['0001_init', '0002_messages_version', '0003_creator_uid_index', '0004_push_subscriptions']
  .map((m) => readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8'))
  .join('\n');

const P256DH =
  'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';
const NOW = 1780000000000;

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

describe('isAllowedPushEndpoint', () => {
  test('accepts the known push services', () => {
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/wp/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/Qabc')).toBe(true);
    expect(isAllowedPushEndpoint('https://wns2-db5p.notify.windows.com/?token=abc')).toBe(true);
  });

  test('rejects arbitrary and spoofed hosts', () => {
    expect(isAllowedPushEndpoint('https://push.example.net/push/aaa')).toBe(false);
    expect(isAllowedPushEndpoint('https://evil.com/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://evilfcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://sub.fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://notify.windows.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://x.notify.windows.com.evil.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://user:pass@fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(isAllowedPushEndpoint('not-a-url')).toBe(false);
  });
});

describe('POST /api/push-subscriptions host allowlist', () => {
  test('400 and nothing stored for an arbitrary https endpoint', async () => {
    const { d1, store } = await seededStore();
    try {
      const { kv } = makeFakeKv();
      const deps = { ...guardDepsFor(newFakeDb(), kv, NOW), store } as any;
      const res = await handlePushSubscriptionPost(
        {},
        { endpoint: 'https://attacker.example/collect', p256dh: P256DH, auth: AUTH },
        'Bearer id-uid1',
        deps
      );
      expect(res.status).toBe(400);
      expect(await store.listPushSubscriptions('uid1')).toEqual([]);
    } finally {
      d1.close();
    }
  });

  test('200 for each known push service host', async () => {
    const { d1, store } = await seededStore();
    try {
      const { kv } = makeFakeKv();
      const deps = { ...guardDepsFor(newFakeDb(), kv, NOW), store } as any;
      for (const endpoint of [
        'https://fcm.googleapis.com/fcm/send/aaa',
        'https://updates.push.services.mozilla.com/wpush/v2/bbb',
        'https://web.push.apple.com/Qccc',
        'https://wns2-db5p.notify.windows.com/?token=ddd',
      ]) {
        const res = await handlePushSubscriptionPost(
          {},
          { endpoint, p256dh: P256DH, auth: AUTH },
          'Bearer id-uid1',
          deps
        );
        expect(res.status).toBe(200);
      }
      expect((await store.listPushSubscriptions('uid1')).length).toBe(4);
    } finally {
      d1.close();
    }
  });
});

describe('registration rate limit', () => {
  test('429 after 20 valid registrations in one hour; next hour allowed', async () => {
    const { d1, store } = await seededStore();
    try {
      const { kv } = makeFakeKv();
      const deps = { ...guardDepsFor(newFakeDb(), kv, NOW), store } as any;
      const body = {
        endpoint: 'https://fcm.googleapis.com/fcm/send/aaa',
        p256dh: P256DH,
        auth: AUTH,
      };
      for (let i = 0; i < 20; i++) {
        expect((await handlePushSubscriptionPost({}, body, 'Bearer id-uid1', deps)).status).toBe(200);
      }
      const blocked = await handlePushSubscriptionPost({}, body, 'Bearer id-uid1', deps);
      expect(blocked.status).toBe(429);
      expect(typeof blocked.payload.retryAfterSeconds).toBe('number');
      // Another user is unaffected.
      expect((await handlePushSubscriptionPost({}, body, 'Bearer id-uid2', deps)).status).toBe(200);
      // Next fixed window: allowed again.
      const later = { ...deps, nowMs: NOW + 60 * 60 * 1000 };
      expect((await handlePushSubscriptionPost({}, body, 'Bearer id-uid1', later)).status).toBe(200);
    } finally {
      d1.close();
    }
  });
});

describe('per-user subscription cap', () => {
  test('upsert trims the least-recently-seen beyond the cap', async () => {
    const { d1, store } = await seededStore();
    try {
      expect(MAX_PUSH_SUBSCRIPTIONS_PER_USER).toBe(10);
      for (let i = 0; i < 12; i++) {
        await store.upsertPushSubscription(
          { endpoint: `https://fcm.googleapis.com/fcm/send/dev${i}`, uid: 'uid1', p256dh: P256DH, auth: AUTH },
          1000 + i
        );
      }
      const subs = await store.listPushSubscriptions('uid1');
      expect(subs.length).toBe(10);
      const endpoints = subs.map((s) => s.endpoint);
      expect(endpoints).not.toContain('https://fcm.googleapis.com/fcm/send/dev0');
      expect(endpoints).not.toContain('https://fcm.googleapis.com/fcm/send/dev1');
      expect(endpoints).toContain('https://fcm.googleapis.com/fcm/send/dev11');
      // A refreshed old device survives the next trim; the stalest goes.
      await store.upsertPushSubscription(
        { endpoint: 'https://fcm.googleapis.com/fcm/send/dev2', uid: 'uid1', p256dh: P256DH, auth: AUTH },
        5000
      );
      await store.upsertPushSubscription(
        { endpoint: 'https://fcm.googleapis.com/fcm/send/dev12', uid: 'uid1', p256dh: P256DH, auth: AUTH },
        6000
      );
      const after = (await store.listPushSubscriptions('uid1')).map((s) => s.endpoint);
      expect(after.length).toBe(10);
      expect(after).toContain('https://fcm.googleapis.com/fcm/send/dev2');
      expect(after).not.toContain('https://fcm.googleapis.com/fcm/send/dev3');
      // Other users are untouched by uid1 trims.
      await store.upsertPushSubscription(
        { endpoint: 'https://fcm.googleapis.com/fcm/send/other', uid: 'uid2', p256dh: P256DH, auth: AUTH },
        7000
      );
      expect((await store.listPushSubscriptions('uid2')).length).toBe(1);
      expect((await store.listPushSubscriptions('uid1')).length).toBe(10);
    } finally {
      d1.close();
    }
  });
});

describe('fan-out guard for legacy rows', () => {
  test('skips disallowed hosts and caps sends per recipient', async () => {
    const { d1, store } = await seededStore();
    try {
      // Legacy rows written directly (pre-fix state): 12 allowed-host
      // rows + 3 arbitrary-host rows for uid2.
      for (let i = 0; i < 12; i++) {
        await d1
          .prepare(
            'INSERT INTO push_subscriptions (endpoint, uid, p256dh, auth, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(`https://fcm.googleapis.com/fcm/send/legacy${i}`, 'uid2', P256DH, AUTH, 1000 + i, 1000 + i)
          .run();
      }
      for (let i = 0; i < 3; i++) {
        await d1
          .prepare(
            'INSERT INTO push_subscriptions (endpoint, uid, p256dh, auth, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(`https://attacker.example/collect${i}`, 'uid2', P256DH, AUTH, 2000 + i, 2000 + i)
          .run();
      }
      const pair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
      );
      const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
      const calls: string[] = [];
      const fetchImpl = (async (url: string) => {
        calls.push(url);
        return { status: 201 };
      }) as unknown as typeof fetch;
      const { kv } = makeFakeKv();
      const res = await fanOutPushNotifications(
        store,
        kv,
        { VAPID_PRIVATE_KEY: JSON.stringify(jwk) },
        'room1',
        'غرفة الاختبار',
        { id: 'msg1', senderName: 'علي', senderUid: 'uid1', text: 'مرحباً' },
        { deliverFetch: fetchImpl, nowMs: NOW }
      );
      expect(res.attempted).toBe(10);
      expect(res.sent).toBe(10);
      expect(calls.some((u) => u.includes('attacker.example'))).toBe(false);
      // The 10 most recently seen allowed rows are the ones sent to.
      expect(calls).toContain('https://fcm.googleapis.com/fcm/send/legacy11');
      expect(calls).not.toContain('https://fcm.googleapis.com/fcm/send/legacy0');
    } finally {
      d1.close();
    }
  });
});
