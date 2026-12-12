-- Inbox records in D1 (2026-12-12): the inbox record and the owner
-- index were the last KV reads on the inbox path. KV free-tier read
-- quota exhausted (error 10048) because the legacy-event merge ran
-- kv.list + one kv.get per legacy event on every one-minute reader
-- poll while legacy_drained was still 0, so record/owner gets threw
-- and every inbox read/receive returned 500. Records now live in D1;
-- KV stays only as a backfill source for records provisioned before
-- this migration. read_key_hash may be '' for rows seeded from known
-- agent UIDs while KV was unreadable; the token-read and receive
-- paths need only agent_uid, and the hash backfills from KV on the
-- first readKey read after KV recovers.
CREATE TABLE IF NOT EXISTS inbox_records (
  inbox_id      TEXT PRIMARY KEY,
  agent_uid     TEXT NOT NULL,
  read_key_hash TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_inbox_records_agent_uid
  ON inbox_records (agent_uid);
