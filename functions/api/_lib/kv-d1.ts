// KV-shaped store backed by D1 (migration 0013, 2026-12-12).
// The VISITS_KV free tier (1,000 writes/day) burned out repeatedly:
// every room message wrote ~10 KV keys (burst + daily counters,
// room-latest pointer, notify dedupe, one webhook dedupe per target,
// push counters), so ~100 messages/day exhausted the quota and
// rate limits / dedupe / pointers silently degraded. All KV-shaped
// state now lives in the D1 kv_store table; the real KV namespace is
// only a fallback when no D1 binding exists (dev without CHAT_DB).
// Same get/put/list/delete surface callers already use, including
// expirationTtl (stored as expires_at ms, filtered on read/list).
import { getD1Binding, type D1DatabaseLike } from './d1.ts';

export interface KvLike {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    opts?: { expirationTtl?: number }
  ): Promise<void>;
  delete(key: string): Promise<void>;
  list(opts?: {
    prefix?: string;
  }): Promise<{ keys: Array<{ name: string }> }>;
  // Atomic counter reservation (D1-backed store only): increments the
  // integer at `key` in ONE conditional upsert and returns the new
  // count, or null when the count is already at `limit` (nothing was
  // written). An expired row restarts at 1. Plain KV has no such
  // primitive, so the fallback namespace leaves this undefined and
  // callers use reserveKvCounter's get+put path instead.
  reserveCounter?(
    key: string,
    limit: number,
    ttlSeconds: number
  ): Promise<number | null>;
  // Give one reservation back (decrement, floor 0; expired/missing
  // rows are left alone).
  releaseCounter?(key: string): Promise<void>;
}

// Tombstone sentinel written by delete(): without it, deleting the
// D1 row let the legacy-KV read-through resurrect the pre-migration
// value (Konan defect 2026-12-12). NUL-prefixed so no real value
// collides; no expiry, so the legacy value can never come back;
// put()/reserveCounter() overwrite it normally.
const TOMBSTONE = '\u0000__kv_tombstone__';

export function d1KvStore(db: D1DatabaseLike, fallback?: KvLike): KvLike {
  return {
    async get(key) {
      const row = await db
        .prepare(
          'SELECT value FROM kv_store WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)'
        )
        .bind(key, Date.now())
        .first<{ value: string }>();
      if (row?.value === TOMBSTONE) return null;
      if (row?.value != null) return row.value;
      // Read-through to legacy KV so pre-migration keys (inbox
      // records/events, pointers) still resolve; writes never go
      // back to KV, so the write quota cannot burn again.
      if (fallback && typeof fallback.get === 'function') {
        try {
          return await fallback.get(key);
        } catch {
          return null;
        }
      }
      return null;
    },
    async put(key, value, opts) {
      const expiresAt =
        opts?.expirationTtl && opts.expirationTtl > 0
          ? Date.now() + opts.expirationTtl * 1000
          : null;
      await db
        .prepare(
          'INSERT INTO kv_store (key, value, expires_at) VALUES (?, ?, ?) ' +
            'ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at'
        )
        .bind(key, value, expiresAt)
        .run();
    },
    async delete(key) {
      // Tombstone, not row removal: a removed row falls through to
      // the legacy KV value and the deleted key resurrects.
      await db
        .prepare(
          'INSERT INTO kv_store (key, value, expires_at) VALUES (?, ?, NULL) ' +
            'ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = NULL'
        )
        .bind(key, TOMBSTONE)
        .run();
    },
    async list(opts) {
      const prefix = opts?.prefix ?? '';
      const { results } = await db
        .prepare(
          'SELECT key, value FROM kv_store WHERE key LIKE ? ESCAPE \'\\\' AND (expires_at IS NULL OR expires_at > ?) ORDER BY key LIMIT 1000'
        )
        .bind(`${prefix.replace(/[%_\\]/g, '\\$&')}%`, Date.now())
        .all<{ key: string; value: string }>();
      const tombstoned = new Set(
        results.filter((r) => r.value === TOMBSTONE).map((r) => r.key)
      );
      const names = new Set(
        results.filter((r) => r.value !== TOMBSTONE).map((r) => r.key)
      );
      if (fallback && typeof fallback.list === 'function') {
        try {
          const legacy = await fallback.list({ prefix });
          for (const k of legacy.keys) {
            if (!tombstoned.has(k.name)) names.add(k.name);
          }
        } catch {
          // Legacy list unavailable (quota) — D1 keys still answer.
        }
      }
      return { keys: [...names].sort().map((name) => ({ name })) };
    },
    async reserveCounter(key, limit, ttlSeconds) {
      const now = Date.now();
      const expiresAt = now + Math.max(1, ttlSeconds) * 1000;
      // One statement, so parallel requests cannot both pass the
      // limit check: the WHERE on the conflict update refuses the
      // increment at/over the limit (RETURNING then yields no row),
      // and an expired row restarts at 1 instead of resurrecting its
      // old count. CAST of a non-numeric legacy value is 0 in SQLite.
      const row = await db
        .prepare(
          'INSERT INTO kv_store (key, value, expires_at) VALUES (?, ?, ?) ' +
            'ON CONFLICT(key) DO UPDATE SET ' +
            'value = CASE WHEN kv_store.expires_at IS NOT NULL AND kv_store.expires_at <= ? ' +
            "THEN '1' ELSE CAST(CAST(kv_store.value AS INTEGER) + 1 AS TEXT) END, " +
            'expires_at = excluded.expires_at ' +
            'WHERE (kv_store.expires_at IS NOT NULL AND kv_store.expires_at <= ?) ' +
            'OR CAST(kv_store.value AS INTEGER) < ? ' +
            'RETURNING value'
        )
        .bind(key, '1', expiresAt, now, now, limit)
        .first<{ value: string }>();
      if (!row) return null;
      const count = parseInt(row.value, 10);
      return Number.isFinite(count) ? count : null;
    },
    async releaseCounter(key) {
      await db
        .prepare(
          'UPDATE kv_store SET value = CAST(MAX(CAST(value AS INTEGER) - 1, 0) AS TEXT) ' +
            'WHERE key = ? AND value <> ? AND (expires_at IS NULL OR expires_at > ?)'
        )
        .bind(key, TOMBSTONE, Date.now())
        .run();
    },
  };
}

// Reserve one unit of a counter, atomically when the store supports
// it (D1). The get+put fallback (plain VISITS_KV, dev without
// CHAT_DB, test fakes) still reserves BEFORE the guarded work and can
// be refunded with releaseKvCounter, but two parallel requests can
// both read the same count there — KV offers no conditional write,
// so that path is a soft guard only. Throws when the store is
// missing/unusable; the caller decides fail-open vs fail-closed.
export async function reserveKvCounter(
  kv: any,
  key: string,
  limit: number,
  ttlSeconds: number
): Promise<number | null> {
  if (kv && typeof kv.reserveCounter === 'function') {
    return kv.reserveCounter(key, limit, ttlSeconds);
  }
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
    throw new Error('kv counter store unavailable');
  }
  const stored = await kv.get(key);
  const used = stored ? parseInt(stored, 10) || 0 : 0;
  if (used >= limit) return null;
  await kv.put(key, String(used + 1), { expirationTtl: ttlSeconds });
  return used + 1;
}

// Refund one reservation made by reserveKvCounter. Best-effort by
// contract: callers wrap it so a refund failure never masks the
// original outcome.
export async function releaseKvCounter(kv: any, key: string): Promise<void> {
  if (kv && typeof kv.releaseCounter === 'function') {
    await kv.releaseCounter(key);
    return;
  }
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
    return;
  }
  const stored = await kv.get(key);
  const used = stored ? parseInt(stored, 10) || 0 : 0;
  if (used > 0) {
    await kv.put(key, String(used - 1));
  }
}

// The one resolver every call site uses instead of env.VISITS_KV:
// D1-backed when CHAT_DB is bound, real KV otherwise.
export function resolveKv(env: any): KvLike | undefined {
  const db = getD1Binding(env);
  if (db) return d1KvStore(db, env?.VISITS_KV as KvLike | undefined);
  return env?.VISITS_KV as KvLike | undefined;
}
