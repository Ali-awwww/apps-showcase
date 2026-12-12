// SPEC-NOTIF-1.1.0 §9 F2 / B9 — push fan-out: approved members except
// the sender, minus disabled users, minus muted rooms, then one Web
// Push POST per subscription; 410/404 deletes the subscription; one
// device failing never stops the others; daily KV counters move.
// TDD: written BEFORE functions/api/_lib/push-fanout.ts.
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { fanOutPushNotifications } from '../functions/api/_lib/push-fanout';
import {
  base64UrlDecode,
  base64UrlEncode,
  derivePushKeyMaterial,
} from '../functions/api/_lib/web-push';
import { makeFakeKv } from './helpers/chatapi-fake';

// The UA private key matching P256DH (RFC 8291 §5 uaPrivate) — the
// fan-out tests decrypt the actually-sent body like a user agent.
const UA_PRIVATE = 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94';

async function importUaKeyPair(): Promise<CryptoKeyPair> {
  const pub = base64UrlDecode(P256DH);
  const x = pub.slice(1, 33);
  const y = pub.slice(33, 65);
  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x: base64UrlEncode(x),
    y: base64UrlEncode(y),
    d: UA_PRIVATE,
  };
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const publicKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
  return { privateKey, publicKey };
}

// Decrypt an aes128gcm body exactly as a user agent would (RFC 8291
// §3.3–§4): salt + rs + keylen + as_public header, then AES-GCM.
async function decryptSentBody(body: Uint8Array): Promise<Record<string, unknown>> {
  const uaKeys = await importUaKeyPair();
  const salt = body.slice(0, 16);
  const asPublic = body.slice(21, 86);
  const mat = await derivePushKeyMaterial({
    uaPublic: base64UrlDecode(P256DH),
    asPublic,
    auth: base64UrlDecode(AUTH),
    ownPrivateKey: uaKeys.privateKey,
    peerPublic: asPublic,
    salt,
  });
  const cekKey = await crypto.subtle.importKey(
    'raw',
    mat.cek as BufferSource,
    { name: 'AES-GCM', length: 128 },
    false,
    ['decrypt']
  );
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: mat.nonce as BufferSource },
    cekKey,
    body.slice(86) as BufferSource
  );
  const bytes = new Uint8Array(plain);
  expect(bytes[bytes.length - 1]).toBe(0x02);
  return JSON.parse(new TextDecoder().decode(bytes.slice(0, -1))) as Record<string, unknown>;
}

const SCHEMA = ['0001_init', '0002_messages_version', '0003_creator_uid_index', '0004_push_subscriptions']
  .map((m) => readFileSync(new URL(`../migrations/${m}.sql`, import.meta.url), 'utf-8'))
  .join('\n');

// A real P-256 keypair makes a real p256dh (65 bytes, 0x04 || x || y);
// the auth secret is a fixed 16 bytes. The fake push service answers
// per endpoint from a status map.
const P256DH =
  'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';
const NOW = 1780000000000; // 2026-05-26 UTC

async function vapidEnv(): Promise<Record<string, string>> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { VAPID_PRIVATE_KEY: JSON.stringify(jwk) };
}

async function seed() {
  const d1 = createSqliteD1(SCHEMA);
  const store = new D1ChatStore(d1);
  await store.putRoom('room1', { name: 'غرفة الاختبار', code: 'ROOM1CODE', creatorToken: 'tok1', createdAt: new Date(1000) });
  await store.putRoomMember('room1', 'mem1', { userId: 'uid1', status: 'approved', createdAt: new Date(1000) });
  await store.putRoomMember('room1', 'mem2', { userId: 'uid2', status: 'approved', createdAt: new Date(1000) });
  await store.putRoomMember('room1', 'mem3', { userId: 'uid3', status: 'approved', createdAt: new Date(1000) });
  await store.putRoomMember('room1', 'mem4', { userId: null, status: 'approved', createdAt: new Date(1000) });
  await store.putRoomMember('room1', 'mem5', { userId: 'uid5', status: 'pending', createdAt: new Date(1000) });
  for (const [uid, ep] of [
    ['uid1', 'https://fcm.googleapis.com/fcm/send/sender'],
    ['uid2', 'https://fcm.googleapis.com/fcm/send/u2'],
    ['uid3', 'https://fcm.googleapis.com/fcm/send/u3'],
  ] as const) {
    await store.upsertPushSubscription({ endpoint: ep, uid, p256dh: P256DH, auth: AUTH }, 1000);
  }
  return { d1, store };
}

function fetchFor(statusByEndpoint: Record<string, number>) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    calls.push(url);
    return { status: statusByEndpoint[url] ?? 201 };
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

// Like fetchFor, but also captures each POST body for decryption.
function fetchCapturing(statusByEndpoint: Record<string, number> = {}) {
  const calls: Array<{ url: string; init: any }> = [];
  const fetchImpl = (async (url: string, init: any) => {
    calls.push({ url, init });
    return { status: statusByEndpoint[url] ?? 201 };
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const MESSAGE = { id: 'msg1', senderName: 'علي', senderUid: 'uid1', text: 'مرحباً بالجميع' };

describe('fanOutPushNotifications', () => {
  test('sends to approved members except the sender; skips null-userId and pending members', async () => {
    const { d1, store } = await seed();
    try {
      const { kv } = makeFakeKv();
      const env = await vapidEnv();
      const { fetchImpl, calls } = fetchFor({});
      const res = await fanOutPushNotifications(store, kv, env, 'room1', 'غرفة الاختبار', MESSAGE, {
        deliverFetch: fetchImpl,
        nowMs: NOW,
      });
      expect(res).toEqual({ attempted: 2, sent: 2, failed: 0, expired: 0, skipped: {}, failures: [] });
      expect(calls.sort()).toEqual([
        'https://fcm.googleapis.com/fcm/send/u2',
        'https://fcm.googleapis.com/fcm/send/u3',
      ]);
      expect(await kv.get(`push-count:${new Date(NOW).toISOString().slice(0, 10)}`)).toBe('2');
    } finally {
      d1.close();
    }
  });

  test('a disabled user and a muted room receive nothing; other rooms still do', async () => {
    const { d1, store } = await seed();
    try {
      await store.putPushSetting('uid2', false, 1000);
      await store.putPushMute('uid3', 'room1', true, 1000);
      // uid3 unmutes room2 only — the room1 mute must still hold.
      await store.putPushMute('uid3', 'room2', false, 1000);
      const { kv } = makeFakeKv();
      const env = await vapidEnv();
      const { fetchImpl, calls } = fetchFor({});
      const res = await fanOutPushNotifications(store, kv, env, 'room1', 'غرفة الاختبار', MESSAGE, {
        deliverFetch: fetchImpl,
        nowMs: NOW,
      });
      expect(res).toEqual({ attempted: 0, sent: 0, failed: 0, expired: 0, skipped: { 'push-disabled': 1, 'room-muted': 1 }, failures: [] });
      expect(calls).toEqual([]);
    } finally {
      d1.close();
    }
  });

  test('a 410 deletes that subscription; a 500 on one device does not stop the others', async () => {
    const { d1, store } = await seed();
    try {
      const { kv } = makeFakeKv();
      const env = await vapidEnv();
      const { fetchImpl } = fetchFor({
        'https://fcm.googleapis.com/fcm/send/u2': 410,
        'https://fcm.googleapis.com/fcm/send/u3': 500,
      });
      const res = await fanOutPushNotifications(store, kv, env, 'room1', 'غرفة الاختبار', MESSAGE, {
        deliverFetch: fetchImpl,
        nowMs: NOW,
      });
      expect(res).toEqual({ attempted: 2, sent: 0, failed: 1, expired: 1, skipped: {}, failures: [{ httpStatus: 410, reason: 'expired-subscription' }, { httpStatus: 500, reason: 'http-error' }] });
      const logs = await store.listDeveloperLogs(10);
      expect(logs.map((l) => l.data.action)).toEqual(['push-delivery-failed', 'push-delivery-failed']);
      expect(logs.map((l) => JSON.parse(l.data.details as string).httpStatus).sort()).toEqual([410, 500]);
      expect(JSON.stringify(logs)).not.toContain('fcm.googleapis.com');
      expect(await store.listPushSubscriptions('uid2')).toEqual([]);
      expect((await store.listPushSubscriptions('uid3')).length).toBe(1);
      const day = new Date(NOW).toISOString().slice(0, 10);
      expect(await kv.get(`push-count:${day}`)).toBeNull();
      expect(await kv.get(`push-failed:${day}`)).toBe('1');
    } finally {
      d1.close();
    }
  });

  test('a bot message (viaApi) is fanned out exactly like a client message', async () => {
    const { d1, store } = await seed();
    try {
      const { kv } = makeFakeKv();
      const env = await vapidEnv();
      const { fetchImpl, calls } = fetchFor({});
      const res = await fanOutPushNotifications(
        store,
        kv,
        env,
        'room1',
        'غرفة الاختبار',
        { ...MESSAGE, viaApi: true },
        { deliverFetch: fetchImpl, nowMs: NOW }
      );
      expect(res.sent).toBe(2);
      expect(calls.length).toBe(2);
    } finally {
      d1.close();
    }
  });

  test('the actually-sent encrypted body carries the message text (SPEC-NOTIF11)', async () => {
    const { d1, store } = await seed();
    try {
      const { kv } = makeFakeKv();
      const env = await vapidEnv();
      const { fetchImpl, calls } = fetchCapturing();
      const res = await fanOutPushNotifications(store, kv, env, 'room1', 'غرفة الاختبار', MESSAGE, {
        deliverFetch: fetchImpl,
        nowMs: NOW,
      });
      expect(res).toEqual({ attempted: 2, sent: 2, failed: 0, expired: 0, skipped: {}, failures: [] });
      expect(calls.length).toBe(2);
      for (const call of calls) {
        expect(call.init.body instanceof Uint8Array).toBe(true);
        const decoded = await decryptSentBody(call.init.body as Uint8Array);
        expect(decoded.text).toBe('مرحباً بالجميع');
        expect(decoded.roomId).toBe('room1');
        expect(decoded.messageId).toBe('msg1');
        expect(decoded.senderName).toBe('علي');
      }
    } finally {
      d1.close();
    }
  });

  test('a message without text sends a payload with no text key (SPEC-NOTIF11)', async () => {
    const { d1, store } = await seed();
    try {
      const { kv } = makeFakeKv();
      const env = await vapidEnv();
      const { fetchImpl, calls } = fetchCapturing();
      const { text: _ignored, ...noText } = MESSAGE;
      const res = await fanOutPushNotifications(store, kv, env, 'room1', 'غرفة الاختبار', noText, {
        deliverFetch: fetchImpl,
        nowMs: NOW,
      });
      expect(res).toEqual({ attempted: 2, sent: 2, failed: 0, expired: 0, skipped: {}, failures: [] });
      expect(calls.length).toBe(2);
      for (const call of calls) {
        const decoded = await decryptSentBody(call.init.body as Uint8Array);
        expect('text' in decoded).toBe(false);
        expect(decoded.roomId).toBe('room1');
      }
    } finally {
      d1.close();
    }
  });

  test('a room with no subscribing members sends nothing and counts nothing', async () => {
    const d1 = createSqliteD1(SCHEMA);
    const store = new D1ChatStore(d1);
    try {
      await store.putRoom('empty', { name: 'فارغة', code: 'EMPTYCODE', creatorToken: 'tokE', createdAt: new Date(1000) });
      const { kv } = makeFakeKv();
      const env = await vapidEnv();
      const { fetchImpl } = fetchFor({});
      const res = await fanOutPushNotifications(store, kv, env, 'empty', 'فارغة', MESSAGE, {
        deliverFetch: fetchImpl,
        nowMs: NOW,
      });
      expect(res).toEqual({ attempted: 0, sent: 0, failed: 0, expired: 0, skipped: {}, failures: [] });
    } finally {
      d1.close();
    }
  });

  test('eligible member without subscription is counted as skipped, not silent', async () => {
    const { d1, store } = await seed();
    try {
      await store.deletePushSubscription('https://fcm.googleapis.com/fcm/send/u3');
      const { kv } = makeFakeKv();
      const env = await vapidEnv();
      const { fetchImpl } = fetchFor({});
      const res = await fanOutPushNotifications(store, kv, env, 'room1', 'غرفة الاختبار', MESSAGE, {
        deliverFetch: fetchImpl,
        nowMs: NOW,
      });
      expect(res.sent).toBe(1);
      expect(res.skipped).toEqual({ 'no-subscription': 1 });
    } finally {
      d1.close();
    }
  });
});
