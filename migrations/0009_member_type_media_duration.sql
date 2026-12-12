-- 0009_member_type_media_duration.sql — member type declaration +
-- voice-message duration persistence (2026-12-12).
-- member_type: NULL = not yet declared (existing members are prompted
-- on next room entry), 'human' | 'ai' = the member's own declaration.
-- Only members declared 'ai' can have their account managed by the room
-- creator (password / bot tokens / webhooks); human and undeclared
-- members are untouchable, enforced server-side on every action.
-- join_requests carries the same column so a declaration made on the
-- join-request form survives approval onto the member row.
-- media_duration_sec: voice length in seconds (0 < x <= 120, audio
-- only — validated in room-messages.ts). The API already accepted and
-- returned mediaDurationSec, but D1 had no column, so the duration was
-- lost on reload; this closes that gap.
-- All three columns nullable, no defaults, no backfill.
ALTER TABLE room_members ADD COLUMN member_type TEXT;
ALTER TABLE join_requests ADD COLUMN member_type TEXT;
ALTER TABLE room_messages ADD COLUMN media_duration_sec REAL;
