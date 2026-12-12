-- 0007_inbox_events.sql — inbox events + read cursors move from KV to D1.
-- Root cause (2026-12-12): Cloudflare KV free tier allows 1,000 writes/day;
-- four agents' one-minute readers plus room polling exhausted it, so the
-- inbox cursor put failed and every read returned 500 with events stuck
-- undelivered, and webhook event puts failed too. D1 has no such daily
-- write ceiling at this scale. KV keeps only the inbox record and the
-- owner index (reads; writes are rare provisioning events). Legacy KV
-- events are still merged on read until they drain/expire.
CREATE TABLE inbox_events (
  inbox_id     TEXT NOT NULL,
  message_id   TEXT NOT NULL,
  sort_key     TEXT NOT NULL,  -- eventSortKey(receivedAtMs, messageId)
  received_at  INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (inbox_id, message_id)
);
CREATE INDEX idx_inbox_events_sort ON inbox_events(inbox_id, sort_key);
CREATE TABLE inbox_cursors (
  inbox_id TEXT PRIMARY KEY,
  cursor   TEXT NOT NULL
);
