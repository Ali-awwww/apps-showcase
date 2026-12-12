-- Release cache in D1 (2026-12-12): /api/latest + /api/releases cache
-- lived in VISITS_KV. KV free-tier read/write/list quotas exhausted
-- 2026-12-12, so the snapshot could neither be read nor stored: every
-- request re-fetched GitHub unauthenticated from shared edge egress,
-- hit the rate limit, and served empty (all apps «قريباً»). The cache
-- now lives in D1 (no daily quota at this scale); KV is read only as
-- a backfill fallback. One row per cache key, payload is the same
-- JSON the KV entries held.
CREATE TABLE IF NOT EXISTS release_cache (
  cache_key  TEXT PRIMARY KEY,
  payload    TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);
