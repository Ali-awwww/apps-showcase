-- Room chat modes (2026-12-12, Ali): normal (all read+talk) and VIP
-- (all read, only creator-chosen speakers may send; creator always
-- may). vip_speakers is a JSON array of member uids.
ALTER TABLE rooms ADD COLUMN chat_mode TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE rooms ADD COLUMN vip_speakers TEXT;
