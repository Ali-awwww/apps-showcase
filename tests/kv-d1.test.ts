// KV-shaped state in D1 (migration 0013, 2026-12-12): the VISITS_KV
// write quota burned at ~10 writes per room message. resolveKv must
// prefer D1, honour TTL, and list by prefix.
import { readFileSync } from 'node:fs';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { resolveKv } from '../functions/api/_lib/kv-d1';

const schema = readFileSync('migrations/0013_kv_store.sql', 'utf-8');

describe('kv store in D1', () => {
  test('resolveKv prefers D1 over a dead KV; get/put/delete/list + TTL', async () => {
    const db = createSqliteD1(schema);
    const deadKv = {
      get: async () => { throw new Error('KV quota 10048'); },
      put: async () => { throw new Error('KV quota 10048'); },
    };
    const kv = resolveKv({ CHAT_DB: db, VISITS_KV: deadKv })!;
    await kv.put('notify:m1', '1', { expirationTtl: 3600 });
    await kv.put('notify:m2', '1');
    await kv.put('room-latest:r1', '{"messageId":"m2"}');
    expect(await kv.get('notify:m1')).toBe('1');
    expect(await kv.get('missing')).toBeNull();
    const listed = await kv.list({ prefix: 'notify:' });
    expect(listed.keys.map((k) => k.name)).toEqual(['notify:m1', 'notify:m2']);
    await kv.delete('notify:m1');
    expect(await kv.get('notify:m1')).toBeNull();
    // Overwrite + expired row filtered.
    await kv.put('notify:m2', '2');
    expect(await kv.get('notify:m2')).toBe('2');
    await db.prepare('UPDATE kv_store SET expires_at = ? WHERE key = ?')
      .bind(Date.now() - 1000, 'notify:m2').run();
    expect(await kv.get('notify:m2')).toBeNull();
    expect((await kv.list({ prefix: 'notify:' })).keys).toEqual([]);
  });

  test('list prefix with _ matches literally, not as LIKE wildcard', async () => {
    const db = createSqliteD1(schema);
    const kv = resolveKv({ CHAT_DB: db })!;
    await kv.put('room_latest:abc', '1');
    await kv.put('roomXlatest:zzz', '1');
    await kv.put('inbox:inbox_1:event:e1', '1');
    const listed = await kv.list({ prefix: 'room_latest:' });
    expect(listed.keys.map((k) => k.name)).toEqual(['room_latest:abc']);
    const inbox = await kv.list({ prefix: 'inbox:inbox_1:event:' });
    expect(inbox.keys.map((k) => k.name)).toEqual(['inbox:inbox_1:event:e1']);
  });

  test('no D1 binding falls back to real KV', () => {
    const kv = { get: async () => null, put: async () => {} };
    expect(resolveKv({ VISITS_KV: kv })).toBe(kv);
    expect(resolveKv({})).toBeUndefined();
  });
});
