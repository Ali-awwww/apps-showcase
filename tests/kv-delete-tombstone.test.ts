// KV delete tombstone (Konan 2026-12-12): deleting a key must not
// let the legacy-KV read-through resurrect its pre-migration value.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import { d1KvStore, type KvLike } from '../functions/api/_lib/kv-d1';

const SCHEMA = readFileSync(
  new URL('../migrations/0013_kv_store.sql', import.meta.url),
  'utf-8'
);

function legacyKv(seed: Record<string, string>): KvLike {
  const map = new Map(Object.entries(seed));
  return {
    get: async (k) => map.get(k) ?? null,
    put: async (k, v) => void map.set(k, v),
    delete: async (k) => void map.delete(k),
    list: async (opts) => ({
      keys: [...map.keys()]
        .filter((k) => k.startsWith(opts?.prefix ?? ''))
        .map((name) => ({ name })),
    }),
  };
}

describe('kv delete tombstone', () => {
  test('deleted key does not resurrect from legacy KV (get + list)', async () => {
    const kv = d1KvStore(
      createSqliteD1(SCHEMA),
      legacyKv({ 'inbox:1': 'legacy', 'inbox:2': 'keep' })
    );
    expect(await kv.get('inbox:1')).toBe('legacy');
    await kv.delete('inbox:1');
    expect(await kv.get('inbox:1')).toBeNull();
    const listed = (await kv.list({ prefix: 'inbox:' })).keys.map((k) => k.name);
    expect(listed).toEqual(['inbox:2']);
  });

  test('put after delete revives the key with the new value', async () => {
    const kv = d1KvStore(createSqliteD1(SCHEMA), legacyKv({ k: 'old' }));
    await kv.delete('k');
    expect(await kv.get('k')).toBeNull();
    await kv.put('k', 'new');
    expect(await kv.get('k')).toBe('new');
  });

  test('delete of a D1-only key stays deleted; releaseCounter keeps tombstone', async () => {
    const kv = d1KvStore(createSqliteD1(SCHEMA), legacyKv({ k: 'old' }));
    await kv.put('k', 'd1');
    await kv.delete('k');
    await kv.releaseCounter?.('k');
    expect(await kv.get('k')).toBeNull();
  });
});
