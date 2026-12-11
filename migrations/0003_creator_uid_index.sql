-- SPEC-DELUSER-1.0.0 §4 — index for the creator-block query
-- (listRoomsByCreatorUid: rooms WHERE creator_uid = ?). No table
-- changes, no data migration.
CREATE INDEX IF NOT EXISTS idx_rooms_creator_uid ON rooms(creator_uid);
