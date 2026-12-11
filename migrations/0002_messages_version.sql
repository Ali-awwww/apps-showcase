-- 0002_messages_version (fix round D1-1.0.2, F-QA2-1): the poll
-- protocol carries no delete/edit signal — a deleted non-newest
-- message (or an edited old one) leaves a ghost in an open room
-- with no recovery at all (the cursor is alive, the poll returns
-- 200/0 new). `messages_version` bumps on every message mutation
-- (send/edit/delete) so the version endpoint can tell clients to
-- re-fetch the full first page, mirroring `members_version`
-- (0001). Applied by `wrangler d1 migrations apply` before cutover;
-- existing rows start at 0.
ALTER TABLE rooms ADD COLUMN messages_version INTEGER NOT NULL DEFAULT 0;
