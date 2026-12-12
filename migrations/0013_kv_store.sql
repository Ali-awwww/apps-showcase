-- Generic KV-shaped store in D1 (2026-12-12): the VISITS_KV free
-- tier (1,000 writes/day) exhausted repeatedly because every room
-- message wrote ~10 KV keys (burst/daily counters, room-latest
-- pointer, notify + per-webhook dedupe, push counters). All
-- KV-shaped state moves here via functions/api/_lib/kv-d1.ts;
-- real KV remains only a no-D1 fallback. expires_at is epoch ms,
-- NULL = no expiry; expired rows are filtered on read.
CREATE TABLE IF NOT EXISTS kv_store (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  expires_at INTEGER
);
