-- Room message budget distribution (Ali, 2026-12-12): creator-set
-- per-member daily limits + exempt members, JSON.
ALTER TABLE rooms ADD COLUMN member_message_limits TEXT;
ALTER TABLE rooms ADD COLUMN member_limit_exempt_uids TEXT;
