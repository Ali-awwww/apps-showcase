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
}

export function d1KvStore(db: D1DatabaseLike, fallback?: KvLike): KvLike {
  return {
    async get(key) {
      const row = await db
        .prepare(
          'SELECT value FROM kv_store WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)'
        )
        .bind(key, Date.now())
        .first<{ value: string }>();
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
      await db.prepare('DELETE FROM kv_store WHERE key = ?').bind(key).run();
    },
    async list(opts) {
      const prefix = opts?.prefix ?? '';
      const { results } = await db
        .prepare(
          'SELECT key FROM kv_store WHERE key LIKE ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY key LIMIT 1000'
        )
        .bind(`${prefix.replace(/[%_\\]/g, '\\$&')}%`, Date.now())
        .all<{ key: string }>();
      const names = new Set(results.map((r) => r.key));
      if (fallback && typeof fallback.list === 'function') {
        try {
          const legacy = await fallback.list({ prefix });
          for (const k of legacy.keys) names.add(k.name);
        } catch {
          // Legacy list unavailable (quota) — D1 keys still answer.
        }
      }
      return { keys: [...names].sort().map((name) => ({ name })) };
    },
  };
}

// The one resolver every call site uses instead of env.VISITS_KV:
// D1-backed when CHAT_DB is bound, real KV otherwise.
export function resolveKv(env: any): KvLike | undefined {
  const db = getD1Binding(env);
  if (db) return d1KvStore(db, env?.VISITS_KV as KvLike | undefined);
  return env?.VISITS_KV as KvLike | undefined;
}
